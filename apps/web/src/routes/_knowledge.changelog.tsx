import { createFileRoute, redirect } from '@tanstack/react-router'
import { GITHUB_URL } from '@/lib/github-url'

export const Route = createFileRoute('/_knowledge/changelog')({
  beforeLoad: () => {
    throw redirect({ href: `${GITHUB_URL}/releases`, replace: true })
  }
})
