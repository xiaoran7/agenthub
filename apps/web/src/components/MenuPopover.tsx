import {
  createContext,
  useContext,
  useId,
  useMemo,
  useRef,
  type ComponentPropsWithRef,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import {
  getDisclosureAriaProps,
  type DisclosureAriaProps,
} from "../lib/aria-state";
import { useMenuKeyboard } from "../lib/useMenuKeyboard";

export interface MenuPopoverContextValue {
  menuId: string;
  closeMenu: () => void;
  closeAndRestoreFocus: () => void;
}

const MenuPopoverContext = createContext<MenuPopoverContextValue | null>(null);

export type AccessibleNameProps =
  | {
      ariaLabel: string;
      ariaLabelledBy?: never;
    }
  | {
      ariaLabel?: never;
      ariaLabelledBy: string;
    };

export interface MenuTriggerAriaProps extends DisclosureAriaProps {
  "aria-haspopup": "menu";
}

export function getMenuTriggerAriaProps(
  open: boolean,
  menuId?: string | undefined,
): MenuTriggerAriaProps {
  return {
    "aria-haspopup": "menu",
    ...getDisclosureAriaProps(open, menuId),
  };
}

export interface MenuPopoverTriggerRenderProps {
  ref: RefObject<HTMLButtonElement | null>;
  ariaProps: MenuTriggerAriaProps;
  menuId: string;
}

export interface MenuPopoverContentRenderProps {
  menuId: string;
  closeAndRestoreFocus: () => void;
}

export type MenuPopoverProps = AccessibleNameProps & {
  open: boolean;
  onClose: () => void;
  id?: string | undefined;
  wrapperClassName?: string | undefined;
  wrapperRef?: RefObject<HTMLDivElement | null> | undefined;
  menuClassName?: string | undefined;
  triggerRef?: RefObject<HTMLButtonElement | null> | undefined;
  menuRef?: RefObject<HTMLDivElement | null> | undefined;
  itemSelector?: string | undefined;
  autoFocusFirst?: boolean | "keyboard" | undefined;
  renderTrigger: (props: MenuPopoverTriggerRenderProps) => ReactNode;
  children: ReactNode | ((props: MenuPopoverContentRenderProps) => ReactNode);
};

export function MenuPopover({
  open,
  onClose,
  id,
  wrapperClassName,
  wrapperRef,
  menuClassName,
  triggerRef: externalTriggerRef,
  menuRef: externalMenuRef,
  itemSelector,
  autoFocusFirst,
  ariaLabel,
  ariaLabelledBy,
  renderTrigger,
  children,
}: MenuPopoverProps) {
  const generatedId = useId();
  const menuId = id ?? generatedId;
  const internalTriggerRef = useRef<HTMLButtonElement>(null);
  const internalMenuRef = useRef<HTMLDivElement>(null);
  const resolvedTriggerRef = externalTriggerRef ?? internalTriggerRef;
  const resolvedMenuRef = externalMenuRef ?? internalMenuRef;

  const { onMenuKeyDown, closeAndRestoreFocus } = useMenuKeyboard({
    open,
    menuRef: resolvedMenuRef,
    triggerRef: resolvedTriggerRef,
    onClose,
    ...(itemSelector !== undefined ? { itemSelector } : {}),
    ...(autoFocusFirst !== undefined ? { autoFocusFirst } : {}),
  });

  const menuContextValue = useMemo<MenuPopoverContextValue>(
    () => ({
      menuId,
      closeMenu: onClose,
      closeAndRestoreFocus,
    }),
    [menuId, onClose, closeAndRestoreFocus],
  );

  const triggerNode = renderTrigger({
    ref: resolvedTriggerRef,
    ariaProps: getMenuTriggerAriaProps(open, menuId),
    menuId,
  });

  const menuNode = open ? (
    <MenuPopoverContext.Provider value={menuContextValue}>
      <div
        ref={resolvedMenuRef}
        id={menuId}
        className={menuClassName}
        role="menu"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        onKeyDown={onMenuKeyDown}
      >
        {typeof children === "function"
          ? children({ menuId, closeAndRestoreFocus })
          : children}
      </div>
    </MenuPopoverContext.Provider>
  ) : null;

  if (wrapperClassName || wrapperRef) {
    return (
      <div className={wrapperClassName} ref={wrapperRef}>
        {triggerNode}
        {menuNode}
      </div>
    );
  }

  return (
    <>
      {triggerNode}
      {menuNode}
    </>
  );
}

export type MenuPopoverItemRole =
  "menuitem" | "menuitemradio" | "menuitemcheckbox";

export type MenuPopoverItemCloseBehavior = "restore" | "transfer" | "none";

export interface MenuPopoverItemProps extends Omit<
  ComponentPropsWithRef<"button">,
  "type" | "role" | "tabIndex"
> {
  role?: MenuPopoverItemRole | undefined;
  closeBehavior?: MenuPopoverItemCloseBehavior | undefined;
}

export function MenuPopoverItem({
  role = "menuitem",
  closeBehavior = "restore",
  disabled,
  onClick,
  ...rest
}: MenuPopoverItemProps) {
  const menuContext = useContext(MenuPopoverContext);

  const handleClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (closeBehavior === "restore") {
      menuContext?.closeAndRestoreFocus();
    } else if (closeBehavior === "transfer") {
      menuContext?.closeMenu();
    }
    onClick?.(event);
  };

  return (
    <button
      {...rest}
      type="button"
      role={role}
      tabIndex={-1}
      disabled={disabled}
      onClick={handleClick}
    />
  );
}

export interface MenuPopoverHeaderProps {
  id?: string | undefined;
  className?: string | undefined;
  children: ReactNode;
}

export function MenuPopoverHeader({
  id,
  className,
  children,
}: MenuPopoverHeaderProps) {
  return (
    <div id={id} className={className} role="presentation">
      {children}
    </div>
  );
}

export type MenuPopoverGroupProps = AccessibleNameProps & {
  id?: string | undefined;
  className?: string | undefined;
  children: ReactNode;
};

export function MenuPopoverGroup({
  id,
  className,
  ariaLabel,
  ariaLabelledBy,
  children,
}: MenuPopoverGroupProps) {
  return (
    <div
      id={id}
      className={className}
      role="group"
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
    >
      {children}
    </div>
  );
}

export interface MenuPopoverSeparatorProps {
  className?: string | undefined;
}

export function MenuPopoverSeparator({ className }: MenuPopoverSeparatorProps) {
  return <div className={className} role="separator" />;
}

export interface MenuPopoverEmptyProps {
  className?: string | undefined;
  children: ReactNode;
}

export function MenuPopoverEmpty({
  className,
  children,
}: MenuPopoverEmptyProps) {
  return (
    <div className={className} role="presentation">
      {children}
    </div>
  );
}
