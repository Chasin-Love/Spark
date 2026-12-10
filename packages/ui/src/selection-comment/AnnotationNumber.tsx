import { cn } from "@/components/lib/utils.js";

/**
 * Annotation number bubble. Shared by the body marker, the composer annotation list and the edit popover, so the same annotation looks the same in all three places:
 * - comment: has a comment, solid
 * - quote: original text only, hollow
 * - sent: already sent with a message, same shape in neutral gray
 * - pending: being added and not yet saved, a dashed reserved number
 */
export type AnnotationNumberVariant =
  | "comment"
  | "quote"
  | "sent-comment"
  | "sent-quote"
  | "pending";

export function annotationVariant(
  comment: string | undefined,
  sent = false,
): Exclude<AnnotationNumberVariant, "pending"> {
  const hasComment = Boolean(comment?.trim());
  if (sent) return hasComment ? "sent-comment" : "sent-quote";
  return hasComment ? "comment" : "quote";
}

export function AnnotationNumber({
  value,
  variant,
  highlighted = false,
  size = "default",
  className,
}: {
  value: number;
  variant: AnnotationNumberVariant;
  highlighted?: boolean;
  /** mark: the corner badge in the body, one size larger than the numbers in lists and cards, with the bottom-left corner pointed toward the end of the selection. */
  size?: "default" | "mark";
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      data-annotation-number-variant={variant}
      className={cn(
        "inline-flex shrink-0 select-none items-center justify-center rounded-full font-semibold leading-none tabular-nums transition-shadow",
        size === "mark" ? "size-4.5 rounded-bl-sm text-ui-sm" : "size-4 text-[10px]",
        variant === "comment" && "bg-icon-blue text-white",
        variant === "quote" && "border border-icon-blue bg-background text-icon-blue",
        variant === "sent-comment" && "bg-foreground-subtlest text-background",
        variant === "sent-quote" &&
          "border border-foreground-subtlest bg-background text-foreground-subtle",
        variant === "pending" &&
          "border border-dashed border-icon-blue bg-background text-icon-blue",
        highlighted && "ring-2 ring-icon-blue/35",
        className,
      )}
    >
      {value}
    </span>
  );
}
