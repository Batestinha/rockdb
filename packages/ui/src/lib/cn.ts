import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      text: ["headline-lg", "headline-md", "headline-sm", "title-lg", "title-md", "title-sm", "body-lg", "body-md", "body-sm", "label-lg", "label-md", "label-sm"],
      color: ["surface", "surface-low", "surface-container", "surface-high", "surface-highest", "on-surface", "on-surface-variant", "muted", "outline", "outline-variant",
        "primary", "on-primary", "primary-container", "on-primary-container", "error", "warning", "success", "info", "hover", "selected", "scrim"],
      radius: ["xs", "sm", "md", "lg", "xl"],
    },
  },
});

/** Joins class names; later Tailwind utilities win over earlier ones. */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
