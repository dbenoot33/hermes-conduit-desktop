import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const workflow = (name: string) => readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8')
const LIST = /contains\(fromJSON\('(\[[^\]]*\])'\), github\.event\.pull_request\.user\.login\)/g
const lists = (text: string) => [...text.matchAll(LIST)].map((match) => match[1])

// A fork's PR packages on a Mac only for a trusted contributor or with the run-review label (Eric, 2026-12-23).
// hermes-conduit's scripts/tests/test_fork_mac_build.py runs the mac-build job, which both repos carry.
it('trusts the same contributors with a Mac runner as with a review', () => {
  const mac = lists(workflow('ci.yml'))
  const reviews = lists(workflow('opencode-review.yml'))
  expect(mac).toHaveLength(1)
  expect(reviews.length).toBeGreaterThan(0)
  expect(new Set([...mac, ...reviews]).size).toBe(1)
})
