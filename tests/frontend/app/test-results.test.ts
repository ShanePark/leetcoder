import { describe, expect, it } from 'vitest'
import {
  autoSelectedTestKey,
  charDiffSegments,
  conciseTestFailureMessage,
  defaultVisibleTests,
  filterTestDiagnostics,
  firstFailedTestKey,
  presentTestResult,
  relevantTestStackFrames,
  testCaseDetailSectionOrder,
  testFailureMessage,
  testOutputSegments,
  testResultBannerMessage,
} from '../../../src/app'
import type { TestCaseResult, TestDiagnostic } from '../../../src/backend'
import { failedTestInvocationLocation } from '../../../src/app/test-results'

describe('test failure and diagnostic presentation helpers', () => {
  it('finds the active test call after implementation and framework frames', () => {
    const test: TestCaseResult = {
      name: 'test()', className: 'shane.leetcode.Q2097', status: 'error',
      file: 'Q2097.java', line: 47,
      details: 'java.util.NoSuchElementException: No value present\n'
        + '    at java.base/java.util.Optional.orElseThrow(Optional.java:377)\n'
        + '    at shane.leetcode.Q2097.findRoot(Q2097.java:47)\n'
        + '    at shane.leetcode.Q2097.validArrangement(Q2097.java:29)\n'
        + '    at org.junit.internal.TestHelper.test(TestHelper.java:99)\n'
        + '    at other.Q2097.test(Q2097.java:70)\n'
        + '    at shane.leetcode.Q2097.test(Q2097.java:18)',
    }
    expect(failedTestInvocationLocation(test)).toEqual({ file: 'Q2097.java', line: 18 })
    expect(failedTestInvocationLocation({ ...test, status: 'passed' })).toBeNull()
    expect(failedTestInvocationLocation({ ...test, details: 'at shane.leetcode.Q2097.findRoot(Q2097.java:47)' })).toBeNull()
  })

  it('matches parameterized method names and preserves unknown test locations', () => {
    const test: TestCaseResult = {
      name: 'checksPair(int, int)[2]', className: 'example.Q1', status: 'failed',
      details: '    at app/example.Q1.checksPair(Q1.java:22)',
    }
    expect(failedTestInvocationLocation(test)).toEqual({ file: 'Q1.java', line: 22 })
    expect(failedTestInvocationLocation({ ...test, className: undefined, file: 'src/Q1.java' }))
      .toEqual({ file: 'Q1.java', line: 22 })
    expect(failedTestInvocationLocation({ ...test, className: undefined, file: 'src/Other.java' })).toBeNull()
    expect(failedTestInvocationLocation({ ...test, name: '[2] custom display name' })).toBeNull()
    expect(failedTestInvocationLocation({ ...test, details: 'at example.Q1.checksPair(Q1.java:0)' })).toBeNull()
    expect(failedTestInvocationLocation({ ...test, details: undefined })).toBeNull()
  })

  it('labels stopped and timed-out runs with their termination reason', () => {
    const stopped = {
      success: false,
      phase: 'cancelled',
      summary: { total: 0, passed: 0, failed: 0, skipped: 0, errors: 0 },
      tests: [],
      diagnostics: [{ severity: 'error', message: 'Test run stopped by user.' }],
      stdout: '',
      stderr: 'Test run stopped by user.',
    }
    const timedOut = {
      ...stopped,
      phase: 'timedOut',
      diagnostics: [{ severity: 'error', message: 'Tests exceeded the 5-second execution limit.' }],
      stderr: 'Tests exceeded the 5-second execution limit.',
    }

    expect(presentTestResult(stopped).statusLabel).toBe('Stopped')
    expect(testResultBannerMessage(stopped)).toBe('Test run stopped')
    expect(testFailureMessage(stopped)).toBe('Test run stopped by user.')
    expect(presentTestResult(timedOut).statusLabel).toBe('Timed out')
    expect(testResultBannerMessage(timedOut)).toContain('timed out')
    expect(testFailureMessage(timedOut)).toBe('Tests exceeded the 5-second execution limit.')
  })

  it('creates continuous output segments without empty stream placeholders', () => {
    expect(testOutputSegments('hello\n', '')).toEqual([
      { stream: 'stdout', text: 'hello\n' },
    ])
    expect(testOutputSegments('', 'warning\n')).toEqual([
      { stream: 'stderr', text: 'warning\n' },
    ])
    expect(testOutputSegments('out\n', 'err\n')).toEqual([
      { stream: 'stdout', text: 'out\n' },
      { stream: 'stderr', text: 'err\n' },
    ])
    expect(testOutputSegments('out', 'err')).toEqual([
      { stream: 'stdout', text: 'out\n' },
      { stream: 'stderr', text: 'err' },
    ])
    expect(testOutputSegments('\u001b[31m \u001b[0m', '\n\t')).toEqual([])
  })

  it('formats expected and actual values and strips the assertion exception prefix', () => {
    expect(conciseTestFailureMessage({
      name: 'asserts',
      status: 'failed',
      message: 'org.opentest4j.AssertionFailedError: ignored message',
      expected: '3',
      actual: '2',
    })).toBe('Expected 3, but was 2')

    const test: TestCaseResult = {
      name: 'asserts',
      status: 'failed',
      details: 'org.opentest4j.AssertionFailedError: expected 3 but was 2\n'
        + '    at shane.leetcode.Q1Test.asserts(Q1Test.java:12)\n'
        + '    at org.junit.jupiter.api.Assertions.assertEquals(Assertions.java:100)\n'
        + '    at java.base/java.lang.reflect.Method.invoke(Method.java:1)',
    }
    expect(conciseTestFailureMessage(test)).toBe('expected 3 but was 2')
    expect(relevantTestStackFrames(test.details)).toEqual([
      'at shane.leetcode.Q1Test.asserts(Q1Test.java:12)',
    ])
  })

  it('puts selected-test console output before structured comparison details', () => {
    expect(testCaseDetailSectionOrder({
      name: 'printsAndFails',
      status: 'failed',
      stdout: 'debug output\n',
      stderr: 'warning\n',
      expected: '3',
      actual: '2',
      details: 'at shane.leetcode.Q1Test.printsAndFails(Q1Test.java:12)',
    })).toEqual(['console', 'comparison', 'stack'])
  })

  it('keeps a failure message for unstructured failures', () => {
    expect(testCaseDetailSectionOrder({
      name: 'throws',
      status: 'failed',
      message: 'Expected an exception to be thrown',
      details: 'at shane.leetcode.Q1Test.throws(Q1Test.java:12)',
    })).toEqual(['failure', 'stack'])
  })

  it('hides only the noisy unknown-enum Status warnings', () => {
    const diagnostics: TestDiagnostic[] = [
      { severity: 'warning', message: 'warning: unknown enum constant Status.REQUIRED' },
      { severity: 'warning', message: 'unchecked conversion' },
      { severity: 'error', message: 'unknown enum constant Status.REQUIRED' },
    ]
    expect(filterTestDiagnostics(diagnostics)).toEqual([diagnostics[1]])
    expect(filterTestDiagnostics([
      { severity: '', message: 'unknown enum constant Foo.BAR' },
    ])).toEqual([])
  })

  it('keeps every test visible, ordered failed → errors → passed → skipped', () => {
    const tests: TestCaseResult[] = [
      { name: 'pass', status: 'passed' },
      { name: 'err', status: 'error' },
      { name: 'fail', status: 'failed' },
      { name: 'skip', status: 'skipped' },
      { name: 'fail2', status: 'failed' },
    ]
    expect(defaultVisibleTests(tests).map((test) => test.name))
      .toEqual(['fail', 'fail2', 'err', 'pass', 'skip'])
    // A live run keeps arrival order so rows do not jump while streaming.
    expect(defaultVisibleTests(tests, true)).toEqual(tests)
  })

  it('produces a character-level diff only for differing single-line values', () => {
    expect(charDiffSegments('[1, 2, 3]', '[1, 4, 3]')).toEqual({
      prefix: '[1, ',
      expectedMid: '2',
      actualMid: '4',
      suffix: ', 3]',
    })
    expect(charDiffSegments('abc', 'abcdef')).toEqual({
      prefix: 'abc',
      expectedMid: '',
      actualMid: 'def',
      suffix: '',
    })
    expect(charDiffSegments('same', 'same')).toBeNull()
    expect(charDiffSegments('multi\nline', 'multi line')).toBeNull()
    expect(charDiffSegments('true', 'false')).toBeNull()
    expect(charDiffSegments('left', 'right')).toBeNull()
    expect(charDiffSegments('foo1', 'bar1')).toBeNull()
  })
})

describe('test result selection', () => {
  it('auto-selects the first live failure while retaining automatic selection', () => {
    const firstFailure = [
      { name: 'passesFirst', status: 'passed' as const },
      { name: 'failsFirst', status: 'failed' as const, className: 'Suite' },
    ]
    const selected = autoSelectedTestKey(firstFailure, null, false)
    expect(selected).toBe('Suite:failsFirst')
    expect(autoSelectedTestKey([
      ...firstFailure,
      { name: 'errorsLater', status: 'error' as const, className: 'Suite' },
    ], selected, false)).toBe(selected)
  })

  it('does not replace an explicit root or row selection', () => {
    const tests: TestCaseResult[] = [
      { name: 'fails', status: 'failed', className: 'Suite' },
    ]
    expect(autoSelectedTestKey(tests, null, true)).toBeNull()
    expect(autoSelectedTestKey(tests, 'Suite:chosen', true)).toBe('Suite:chosen')
  })

  it('selects the first failed or errored test in runner order', () => {
    expect(firstFailedTestKey([
      { name: 'passesFirst', status: 'passed' },
      { name: 'failsFirst', status: 'failed', className: 'Suite' },
      { name: 'errorsLater', status: 'error', className: 'Suite' },
    ])).toBe('Suite:failsFirst')
  })

  it('leaves the run root selected when no test case failed', () => {
    expect(firstFailedTestKey([
      { name: 'passes', status: 'passed' },
      { name: 'skips', status: 'skipped' },
    ])).toBeNull()
    expect(firstFailedTestKey([])).toBeNull()
  })
})
