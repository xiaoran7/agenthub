import { useId } from "react";

export interface FormFieldAriaProps {
  "aria-invalid"?: true | undefined;
  "aria-describedby"?: string | undefined;
}

export function getFormFieldAriaProps(
  errorId: string,
  hasError: boolean,
  extraDescribedBy?: string | undefined,
): FormFieldAriaProps {
  if (!hasError) {
    return extraDescribedBy ? { "aria-describedby": extraDescribedBy } : {};
  }
  const describedBy = extraDescribedBy
    ? `${extraDescribedBy} ${errorId}`
    : errorId;
  return {
    "aria-invalid": true,
    "aria-describedby": describedBy,
  };
}

export interface FormFieldErrorBinding {
  id: string;
  hasError: boolean;
  inputProps: (
    invalid?: boolean,
    extraDescribedBy?: string | undefined,
  ) => FormFieldAriaProps;
}

function hasNonEmptyMessage(message: string | undefined): message is string {
  return message !== undefined && message.trim().length > 0;
}

export function useFormFieldError(
  message: string | undefined,
): FormFieldErrorBinding {
  const id = useId();
  const hasError = hasNonEmptyMessage(message);
  return {
    id,
    hasError,
    inputProps: (invalid = true, extraDescribedBy?: string | undefined) =>
      getFormFieldAriaProps(id, hasError && invalid, extraDescribedBy),
  };
}

export interface FormFieldErrorProps {
  id: string;
  message: string | undefined;
  className?: string | undefined;
}

export function FormFieldError({
  id,
  message,
  className,
}: FormFieldErrorProps) {
  if (!hasNonEmptyMessage(message)) {
    return null;
  }
  return (
    <p id={id} className={className} role="alert">
      {message}
    </p>
  );
}
