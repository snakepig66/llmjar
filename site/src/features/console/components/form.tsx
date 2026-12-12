import type { InputHTMLAttributes, SelectHTMLAttributes } from 'react'

import { cn } from '@/lib/cn'
import { Field, Input, Notice, selectFieldClass } from '@/ui'

// Field and Notice are the shared ui components; this module keeps the console's
// native select and text input wrappers.
export { Field, Notice }


/** Native select on the shared ui bed; the native arrow is kept. */
export function Select({ className, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={cn(selectFieldClass, 'appearance-auto pr-4', className)}
      {...props}
    />
  )
}

export interface TextInputProps extends InputHTMLAttributes<HTMLInputElement> {
  invalid?: boolean
  mono?: boolean
}

export function TextInput({ invalid = false, mono = false, className, ...props }: TextInputProps) {
  return (
    <Input
      invalid={invalid}
      mono={mono}
      className={cn('h-12 text-body', className)}
      {...props}
    />
  )
}
