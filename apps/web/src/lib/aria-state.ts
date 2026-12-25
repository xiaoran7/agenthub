export type AriaCurrentToken =
  "page" | "step" | "location" | "date" | "time" | "true";

export interface CurrentItemAriaProps {
  "aria-current"?: AriaCurrentToken | undefined;
}

export function getCurrentItemAriaProps(
  isCurrent: boolean,
  token: AriaCurrentToken = "page",
): CurrentItemAriaProps {
  if (!isCurrent) {
    return {};
  }
  return {
    "aria-current": token,
  };
}

export interface DisclosureAriaProps {
  "aria-expanded": boolean;
  "aria-controls"?: string | undefined;
}

export function getDisclosureAriaProps(
  expanded: boolean,
  controlsId?: string | undefined,
): DisclosureAriaProps {
  const trimmedId = controlsId?.trim();
  if (expanded && trimmedId) {
    return {
      "aria-expanded": true,
      "aria-controls": trimmedId,
    };
  }
  return {
    "aria-expanded": expanded,
  };
}
