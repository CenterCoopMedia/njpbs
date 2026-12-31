// ESLint rule: a new raw timer fails the code health check. It stops a guessed wait that acts too early
// or too late and is then copied. eslint-suppressions.json records the timers each file still has, and
// .github/scripts/report-code-health.mjs keeps those numbers going down. Delete the file when it is empty, and
// this rule on the owner's word.
//
// The rule counts each use of setTimeout, setInterval or an import of the timers modules, and each call of a
// function named sleep or delay. It does not see a local wrapper with another name, a shell sleep, or
// AbortSignal.timeout, which guards one call.

// The permanent exceptions, one line each: file, the code on the timer's line, and why it is right.
// One line exempts one timer. A line that matches no timer in its file fails.
const EXCEPTIONS = [
  ["admin/src/lib/wait-for-turn.ts", "const timer = setTimeout(() => {", "the pause inside whenItsTurn"],
  ["admin/src/lib/wait-for-turn.ts", "await delay(ASK_AGAIN_MS, signal)", "the pause between two requests"],
  ["scripts/lib/provider-call.mjs", "readBackWrite(label, read, { wait = pause", "the pause between two reads"],
  [
    "scripts/lib/provider-call.mjs",
    "providerCall(label, call, { wait = pause",
    "the pause before a failed call repeats",
  ],
];

const MESSAGE = [
  "Raw timer. Wait on a signal instead: readBackWrite (scripts/lib/provider-call.mjs) in scripts,",
  "onSnapshot, whenItsTurn or focusAfterReply (admin/src/lib) in Admin, a document trigger in Functions.",
  "Only a typing debounce, a pause between two checks in a helper or a time that a person chose can stay:",
  "add one line to EXCEPTIONS in scripts/lib/raw-timers.mjs.",
].join(" ");

const TIMERS = new Set(["setTimeout", "setInterval"]);
const WAITS = new Set(["sleep", "delay"]);
const GLOBALS = new Set(["window", "globalThis", "self", "global"]);
const MODULES = /^(?:node:)?timers(?:\/promises)?$/;

const unwrap = (node) => (node?.type === "AwaitExpression" ? node.argument : node);

/** require("timers/promises") or import("timers/promises") */
function loadsTimers(node) {
  if (node?.type === "ImportExpression") return MODULES.test(node.source.value);
  return node?.type === "CallExpression" && node.callee.name === "require" && MODULES.test(node.arguments[0]?.value);
}

/** The module of an import declaration, or of TypeScript's import name = require("module"). */
const importedModule = ({ source, moduleReference }) => (source ?? moduleReference?.expression)?.value;

function isTimersBinding({ defs }) {
  return defs.some(({ type, node, parent }) =>
    type === "ImportBinding"
      ? MODULES.test(importedModule(parent))
      : type === "Variable" && loadsTimers(unwrap(node.init)),
  );
}

const rule = {
  meta: { type: "problem", schema: [] },
  create(context) {
    const { sourceCode, cwd, physicalFilename } = context;
    const file = physicalFilename.slice(cwd.length + 1).replaceAll("\\", "/");
    const sites = new Set();
    const property = ({ computed, property: key }) => (computed ? key.value : key.name);
    return {
      MemberExpression(node) {
        if (TIMERS.has(property(node)) && GLOBALS.has(node.object.name)) sites.add(node);
      },
      CallExpression(node) {
        const { callee } = node;
        if (WAITS.has(callee.type === "MemberExpression" ? property(callee) : callee.name)) sites.add(callee);
        if (loadsTimers(node)) sites.add(node);
      },
      ImportExpression(node) {
        if (loadsTimers(node)) sites.add(node);
      },
      "Program:exit"(program) {
        const { globalScope, scopes } = sourceCode.scopeManager;
        const used = (reference) => reference.isRead() && reference.isValueReference !== false;
        const globals = [
          ...globalScope.through,
          ...globalScope.variables.filter(({ defs }) => !defs.length).flatMap(({ references }) => references),
        ].filter(({ identifier }) => TIMERS.has(identifier.name));
        const imported = scopes.flatMap(({ variables }) => variables).filter(isTimersBinding);
        // The load itself is not a second timer when its binding is counted.
        for (const { defs } of imported) for (const { node } of defs) sites.delete(unwrap(node.init));
        for (const reference of [...globals, ...imported.flatMap(({ references }) => references)]) {
          const { identifier } = reference;
          if (used(reference) && identifier.parent.type !== "TSTypeQuery") sites.add(identifier);
        }

        const unused = EXCEPTIONS.filter(([path]) => path === file);
        for (const node of sites) {
          const line = sourceCode.lines[node.loc.start.line - 1];
          const exception = unused.findIndex(([, code]) => line.includes(code));
          if (exception >= 0) unused.splice(exception, 1);
          else context.report({ node, message: MESSAGE });
        }
        // The parts of an Astro page are linted one by one, so no part can tell that an exception is unused.
        if (file.endsWith(".astro")) return;
        for (const [, code] of unused)
          context.report({ node: program, message: `Remove the exception "${code}" from scripts/lib/raw-timers.mjs.` });
      },
    };
  },
};

export const RAW_TIMER_RULE = "njpbs/raw-timer";
export const rawTimers = {
  files: ["**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts,astro}"],
  ignores: ["**/{test,tests,tests-e2e,render-tests,browser-tests,e2e,fixtures,__tests__}/**", "**/*.{test,spec}.*"],
  plugins: { njpbs: { rules: { "raw-timer": rule } } },
  rules: { [RAW_TIMER_RULE]: "error" },
};
