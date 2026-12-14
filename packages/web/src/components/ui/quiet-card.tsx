import type { ButtonHTMLAttributes } from 'react'

export function QuietCard({ className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...props}
      className={`rounded-[var(--radius-xl)] border-none bg-surface-secondary hover:[background-image:linear-gradient(var(--fill-tertiary),var(--fill-tertiary))] transition-[background-color,scale] duration-150 ease-[var(--ease-smooth)] active:scale-[0.99] ${className}`}
    />
  )
}
