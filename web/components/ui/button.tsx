import { Slot } from '@radix-ui/react-slot';
import * as React from 'react';

import { cn } from '@/lib/utils';

/** Buttons in the original Snowball style (app/legacy.css): plain, primary (blue), danger or go (green). */
type Variant = 'default' | 'primary' | 'destructive' | 'danger' | 'go' | 'outline' | 'secondary' | 'ghost' | 'link';
const CLASS: Record<Variant, string> = {
  default: 'primary', primary: 'primary', destructive: 'danger', danger: 'danger', go: 'go',
  outline: '', secondary: '', ghost: '', link: 'linkish',
};

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  asChild?: boolean;
  variant?: Variant;
  size?: 'default' | 'sm' | 'lg' | 'icon';
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = 'default', size: _size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : 'button';
    return <Comp className={cn('btn', CLASS[variant], className)} ref={ref} {...props} />;
  },
);
Button.displayName = 'Button';

export { Button };
