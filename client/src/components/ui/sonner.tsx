"use client"

import { Toaster as Sonner, type ToasterProps } from "sonner"
import { CircleCheckIcon, InfoIcon, TriangleAlertIcon, OctagonXIcon, Loader2Icon } from "lucide-react"

import { useResolvedTheme } from "@/lib/theme"

// Reads the console's own theme store rather than next-themes. The upstream
// shadcn block calls `useTheme()` from next-themes, but this app never rendered
// a next-themes provider - so the hook fell back to "system" and toasts tracked
// the OS instead of the app. src/lib/theme.ts is where the preference actually
// lives, and useResolvedTheme collapses "system" to the theme being painted.
const Toaster = ({ ...props }: ToasterProps) => {
  const theme = useResolvedTheme()

  return (
    <Sonner
      theme={theme}
      className="toaster group"
      icons={{
        success: (
          <CircleCheckIcon className="size-4" />
        ),
        info: (
          <InfoIcon className="size-4" />
        ),
        warning: (
          <TriangleAlertIcon className="size-4" />
        ),
        error: (
          <OctagonXIcon className="size-4" />
        ),
        loading: (
          <Loader2Icon className="size-4 animate-spin" />
        ),
      }}
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--border-radius": "var(--radius)",
        } as React.CSSProperties
      }
      // break-words on the title and the description because a toast is how a
      // failed mutation reports, and the message is the api's verbatim 4xx body
      // (lib/api only replaces 5xx bodies). Those carry unbroken tokens - a
      // module path, a url, an agent id - and sonner gives the toast a fixed
      // --width with no wrapping rule of its own, so the one line an operator
      // needed ran out of the panel. Wrapping rather than truncating: there is
      // nowhere else to read it.
      toastOptions={{
        classNames: {
          toast: "cn-toast",
          title: "break-words",
          description: "break-words",
        },
      }}
      {...props}
    />
  )
}

export { Toaster }
