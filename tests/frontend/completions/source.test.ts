import { describe, expect, it } from 'vitest'
import { labels } from './helpers'

describe('lightweight Java completions', () => {
it('shows fields declared later and methods from this.', () => {
    const source = `class Solution {
      void test() { this.| }
      List<Integer> later;
      int helper(int value) { return value; }
    }`
    const options = labels(source)
    expect(options).toContain('later')
    expect(options).toContain('helper(int value)')
  })

it('returns Java keywords, variables, and methods for explicit Ctrl+Space', () => {
    const source = 'class Solution { int answer; int helper(int value) { return value; } void test() { | } }'
    const options = labels(source, true)
    expect(options).toContain('answer')
    expect(options).toContain('helper(int value)')
    expect(options).toContain('return')
    expect(options).toContain('ArrayList')
  })
})
