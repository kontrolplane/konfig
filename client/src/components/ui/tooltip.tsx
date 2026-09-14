import * as React from "react"
import { Tooltip as TooltipPrimitive } from "radix-ui"

import { useTooltipsEnabled } from "@/lib/tooltips"
import { cn } from "@/lib/utils"

function TooltipProvider({
  delayDuration = 0,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return (
    <TooltipPrimitive.Provider
      data-slot="tooltip-provider"
      delayDuration={delayDuration}
      {...props}
    />
  )
}

// Honours the "disable tooltips" preference here rather than at the call sites,
// so it applies to every tooltip in the console without any of them knowing
// about it. Forcing `open` to false leaves the trigger and its layout untouched
// and only stops the panel from opening; a caller that drives `open` itself
// still wins while tooltips are enabled.
function Tooltip({
  open,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  const enabled = useTooltipsEnabled()

  return (
    <TooltipPrimitive.Root
      data-slot="tooltip"
      open={enabled ? open : false}
      {...props}
    />
  )
}

function TooltipTrigger({
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />
}

function TooltipContent({
  className,
  sideOffset = 0,
  children,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Content>) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        className={cn(
          // break-words is load-bearing, not decoration. The panel is an
          // inline-flex box with a max width, so its text is a flex item at
          // min-width:auto and cannot shrink below its own min-content. A hint
          // carrying one unbroken token - a file path, a sha, an agent id, which
          // is most of what this console puts in a tooltip - therefore had a
          // min-content as wide as the token and simply overflowed the box.
          // Allowing a break inside the word lowers min-content, so the panel
          // can honour its own max width.
          "z-50 inline-flex w-fit max-w-xs origin-(--radix-tooltip-content-transform-origin) items-center gap-1.5 whitespace-normal break-words rounded-md bg-foreground px-3 py-1.5 text-xs text-background has-data-[slot=kbd]:pr-1.5 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 **:data-[slot=kbd]:relative **:data-[slot=kbd]:isolate **:data-[slot=kbd]:z-50 **:data-[slot=kbd]:rounded-sm data-[state=delayed-open]:animate-in data-[state=delayed-open]:fade-in-0 data-[state=delayed-open]:zoom-in-95 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          className
        )}
        {...props}
      >
        {children}
        {/* rounded-xs rather than the rounded-[2px] the preset ships: the
            radius scale in index.css is redefined against --radius, so a
            literal 2px was the one corner in the console that did not move
            with it. */}
        <TooltipPrimitive.Arrow className="z-50 size-2.5 translate-y-[calc(-50%_-_2px)] rotate-45 rounded-xs bg-foreground fill-foreground" />
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  )
}

export { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger }
