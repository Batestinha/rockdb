import * as React from "react";


/** Descendants inherit form or scope disability unless explicitly overridden. */
export const DisabledContext = React.createContext<boolean>(false);


export function useFormItemControl<T extends { disabled?: boolean | undefined }>(props: T): T {
  const inherited = React.useContext(DisabledContext);
  return { ...props, disabled: props.disabled ?? (inherited || undefined) };
}
