import * as React from "react"
import { Loader2Icon } from "lucide-react"

import { cn } from "@/lib/utils"

// Local change: the registry ships an <IconPlaceholder lucide="Loader2Icon" .../>
// that the CLI resolves against the project's icon library. components.json
// sets `iconLibrary: "lucide"`, so this is that resolution written out.
function Spinner({ className, ...props }: React.ComponentProps<"svg">) {
  return (
    <Loader2Icon
      data-slot="spinner"
      role="status"
      aria-label="Loading"
      className={cn("size-4 animate-spin", className)}
      {...props}
    />
  )
}

export { Spinner }
