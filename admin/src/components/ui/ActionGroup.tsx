// Action groups (#1490, audit class 1). A run of buttons always sits under a visible heading that
// names those actions, so proximity never makes an action read as part of an unrelated section.
// DangerZone is the one place a destructive action lives: last in its pane, after Save, set apart
// by space and the danger line, never inside another disclosure.
import { useId, type ReactNode, type Ref } from "react";
import "./ActionGroup.css";

export interface ActionGroupProps {
  /** Names the actions in the group, for example Save changes, or Delete from library. */
  heading: string;
  headingLevel?: 3 | 4;
  /** One line under the heading, when the actions need a word of context. */
  description?: ReactNode;
  children: ReactNode;
  className?: string;
  layout?: "row" | "stack";
  sectionRef?: Ref<HTMLElement>;
}

export function ActionGroup({
  heading,
  headingLevel = 3,
  description,
  children,
  className,
  layout = "row",
  sectionRef,
}: ActionGroupProps) {
  const id = useId();
  const Heading = headingLevel === 4 ? "h4" : "h3";
  return (
    <section
      aria-labelledby={id}
      className={["ui-action-group", className].filter(Boolean).join(" ")}
      data-layout={layout}
      ref={sectionRef}
    >
      <Heading className="ui-action-group-heading" id={id}>
        {heading}
      </Heading>
      {description ? <p className="ui-action-group-description">{description}</p> : null}
      <div className="ui-action-group-actions">{children}</div>
    </section>
  );
}

export function DangerZone(props: Omit<ActionGroupProps, "layout">) {
  return (
    <ActionGroup {...props} layout="stack" className={["ui-danger-zone", props.className].filter(Boolean).join(" ")} />
  );
}
