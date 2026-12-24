import * as React from "react"
import { Slot } from "@radix-ui/react-slot"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

const buttonVariants = cva(
  "inline-flex select-none items-center justify-center gap-2 whitespace-nowrap rounded-[3px] text-sm font-medium transition-[transform,box-shadow,background-color,border-color,color] duration-75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-45 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default:
          "border border-primary bg-primary font-semibold text-primary-foreground shadow-[0_2px_0_var(--key-primary-edge)] hover:bg-primary/90 active:translate-y-[2px] active:shadow-none",
        destructive:
          "border border-destructive bg-destructive font-semibold text-destructive-foreground shadow-[0_2px_0_rgba(0,0,0,0.35)] hover:bg-destructive/90 active:translate-y-[2px] active:shadow-none",
        outline:
          "hw-key",
        secondary:
          "border border-border bg-secondary text-secondary-foreground shadow-[0_2px_0_var(--key-edge)] hover:bg-accent active:translate-y-[2px] active:shadow-none",
        ghost:
          "text-muted-foreground hover:bg-accent hover:text-accent-foreground",
        link: "text-primary underline-offset-4 hover:underline",
        green:
          "border border-emerald-700 bg-emerald-600 font-semibold text-white shadow-[0_2px_0_#064e3b] hover:bg-emerald-500 active:translate-y-[2px] active:shadow-none",
        blue:
          "border border-primary bg-primary font-semibold text-primary-foreground shadow-[0_2px_0_var(--key-primary-edge)] hover:bg-primary/90 active:translate-y-[2px] active:shadow-none",
        red:
          "border border-destructive bg-destructive font-semibold text-destructive-foreground shadow-[0_2px_0_rgba(0,0,0,0.35)] hover:bg-destructive/90 active:translate-y-[2px] active:shadow-none",
        gray:
          "hw-key",
      },
      size: {
        default: "h-9 px-4 py-2 text-[13px]",
        sm: "h-8 px-3 text-xs",
        lg: "h-11 px-7 text-sm",
        icon: "h-9 w-9",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button"
    return (
      <Comp
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        {...props}
      />
    )
  }
)
Button.displayName = "Button"

export { Button, buttonVariants }
