import { describe, expect, it } from 'vitest'
import { findJavaDebugOutput } from '../../../src/editor/debug-output'
import { javaState } from './helpers'

const SOURCE = `class Solution {
    @Test
    public void test() {
        System.out.println("test");
    }

    public String resultingString(String s) {
        StringBuilder sb = new StringBuilder();
        for (char c : s.toCharArray()) {
            System.out.println("c=" + c);
            if (c == 'a') System.err.println(c);
            sb.append(c); java.lang.System.out.printf("%s%n", sb);
            Runnable r = () -> System.out.println(c);
            // System.out.println("commented");
            out.println(c);
        }
        return sb.toString();
    }

    public static void main(String[] args) {
        System.out.println(new Solution().resultingString("ab"));
    }
}
`

function texts(source: string): string[] {
  const state = javaState(source)
  return findJavaDebugOutput(state).map((output) => state.sliceDoc(output.from, output.to))
}

describe('debug output detection', () => {
  it('finds System.out and System.err statements in solution code only', () => {
    expect(texts(SOURCE)).toEqual([
      'System.out.println("c=" + c);',
      'System.err.println(c);',
      'java.lang.System.out.printf("%s%n", sb);',
    ])
  })

  it('finds output in constructors and switch groups', () => {
    expect(texts('class A { A() { System.out.println(); } void f(int x) { switch (x) { case 1: System.err.print(x); break; } } }'))
      .toEqual(['System.out.println();', 'System.err.print(x);'])
  })
})
