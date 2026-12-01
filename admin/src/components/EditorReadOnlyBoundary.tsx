import { createContext, useContext, type ComponentPropsWithoutRef } from "react";

/** True inside a read-only boundary. Surfaces that `disabled` cannot reach, such as rich text, read it. */
export const EditorReadOnly = createContext(false);

type EditorReadOnlyBoundaryProps = Omit<ComponentPropsWithoutRef<"fieldset">, "disabled"> & { readOnly: boolean };

// `disabled` stops every form control inside. The content stays in the
// accessibility tree, so assistive technology can read an approved or
// scheduled document and inspect it without changing it.
export function EditorReadOnlyBoundary({ readOnly, className, ...props }: EditorReadOnlyBoundaryProps) {
  const outer = useContext(EditorReadOnly);
  return <EditorReadOnly.Provider value={outer || readOnly}>
    <fieldset {...props} className={className ? `editor-readonly-boundary ${className}` : "editor-readonly-boundary"} disabled={readOnly} />
  </EditorReadOnly.Provider>;
}
