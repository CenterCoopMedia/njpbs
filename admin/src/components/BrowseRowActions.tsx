import type { ReactNode } from "react";
import { ControlSizingProvider } from "../context/ControlSizingContext";
import { Menu, type MenuItem } from "./ui/Menu";
import { useMediaQuery } from "./ui/floating";

/** A menu item that repeats a control the row shows inline, such as Details. */
export interface BrowseRowMenuItem extends MenuItem {
  inRow?: boolean;
}

// The same widths and pointers where content-scan-flow.css hides .browse-row-inline.
const ROW_HIDES_INLINE = "(max-width: 1100px), (any-pointer: coarse)";

/**
 * A row's visible Edit action, its quiet inline actions and a "..." menu. The menu holds the
 * actions the row does not show. An item marked inRow repeats an inline action and appears only
 * where the row hides that action.
 */
export function BrowseRowActions({
  primaryAction,
  children,
  items,
  name,
  className = "",
}: {
  primaryAction: ReactNode;
  children?: ReactNode;
  items: readonly BrowseRowMenuItem[];
  name: string;
  className?: string;
}) {
  const inlineHidden = useMediaQuery(ROW_HIDES_INLINE);
  const menuItems = items.map(({ inRow, ...item }) => ({
    ...item,
    hidden: item.hidden || (inRow === true && !inlineHidden),
  }));
  return (
    <ControlSizingProvider size="compact">
      <div className={`browse-row-actions ${className}`}>
        {children ? <div className="browse-row-inline">{children}</div> : null}
        <div className="browse-row-primary">{primaryAction}</div>
        <Menu
          className="browse-row-overflow"
          items={menuItems}
          label={`${name} actions`}
          tooltip={`${name} actions`}
          variant="ghost"
        />
      </div>
    </ControlSizingProvider>
  );
}
