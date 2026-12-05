import { Collapsible as CollapsiblePrimitive } from "radix-ui";
import { cn } from "@/components/lib/utils.js";

function Collapsible({ ...props }: React.ComponentProps<typeof CollapsiblePrimitive.Root>) {
  return <CollapsiblePrimitive.Root data-slot="collapsible" {...props} />;
}

function CollapsibleTrigger({
  ...props
}: React.ComponentProps<typeof CollapsiblePrimitive.CollapsibleTrigger>) {
  return <CollapsiblePrimitive.CollapsibleTrigger data-slot="collapsible-trigger" {...props} />;
}

function CollapsibleContent({
  className,
  children,
  ...props
}: React.ComponentProps<typeof CollapsiblePrimitive.CollapsibleContent>) {
  return (
    <CollapsiblePrimitive.CollapsibleContent
      data-slot="collapsible-content"
      className={cn(
        "overflow-hidden",
        "data-[state=open]:animate-collapsible-down data-[state=closed]:animate-collapsible-up data-[state=closed]:[animation-fill-mode:forwards] transition-none duration-300 ease-in-out",
        "data-[state=open]:[&>div]:animate-in data-[state=open]:[&>div]:fade-in-0",
        "data-[state=closed]:[&>div]:animate-out data-[state=closed]:[&>div]:fade-out-0 data-[state=closed]:[&>div]:[animation-fill-mode:forwards]",
        className,
      )}
      {...props}
    >
      <div className="transition-none duration-300 ease-in-out [--radix-collapsible-content-height:initial] [--radix-collapsible-content-width:initial]">
        {/* The collapse size is consumed only by the outer height animation; inheriting it into a large details subtree would make unrelated descendants
            recompute styles on measurement updates. Internal truncation is inherited, and nested collapsibles still use their own measured values. */}
        {/* Bugfix: a large-conversation resize trace shows that when the collapsible animation layer sets only duration/ease,
            the browser animates scrollbar-color with the default transition-property: all, triggering non-composited animation while dragging the window.
            CSS transitions are explicitly disabled here, keeping only the keyframe animations of animate-in/out. */}
        {/* The same-named group of a nested content would match an ancestor's open and override the current closed fade-out.
            The animation is applied only by the current content's data-state to its direct child layer, keeping height/opacity layered. */}
        {children}
      </div>
    </CollapsiblePrimitive.CollapsibleContent>
  );
}

export { Collapsible, CollapsibleTrigger, CollapsibleContent };
