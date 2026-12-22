import { describe, expect, it } from 'vitest'

import { javaTypeBasedName, loopVariableName } from '../../../src/completions/loop-names'
import { planJavaVariableIntroduction } from '../../../src/java-refactor'
import { createJavaTypeModel } from '../../../src/java-types'

/** What Introduce Variable calls the first element of an array of this name. */
function introducedName(array: string): string {
  const source = `class S { void f(int[] ${array}) { use(${array}[0]); } }`
  const from = source.indexOf(`${array}[0]`)
  const plan = planJavaVariableIntroduction(createJavaTypeModel(source), from, from + array.length + 3)
  return 'reason' in plan ? plan.reason : plan.name
}

describe('the name of one element', () => {
  it.each([
    ['boxes', 'box'], ['buses', 'bus'], ['caches', 'cache'], ['cookies', 'cookie'], ['costs', 'cost'],
    ['dictionaries', 'dictionary'], ['edges', 'edge'], ['heights', 'height'], ['heroes', 'hero'], ['houses', 'house'],
    ['indices', 'index'], ['leaves', 'leaf'], ['lists', 'list'], ['matrices', 'matrix'], ['moves', 'move'],
    ['movies', 'movie'], ['nodes', 'node'], ['nums', 'num'], ['nums1', 'num'], ['people', 'person'],
    ['piles', 'pile'], ['prices', 'price'], ['queries', 'query'], ['ropes', 'rope'], ['stones', 'stone'],
    ['values', 'value'], ['vertices', 'vertex'], ['words', 'word'],
    // Not a plural, or its singular is a keyword: named after the type.
    ['classes', 'i'], ['leave', 'i'], ['pos', 'i'],
  ])('of %s is %s in a loop and in a variable', (array, element) => {
    expect(loopVariableName(array, 'int')).toBe(element)
    expect(introducedName(array)).toBe(element)
  })

  it('takes a name that every object has for a word like any other', () => {
    expect(loopVariableName('constructor', 'int')).toBe('i')
    expect(javaTypeBasedName('constructor')).toBe('constructor')
  })
})
