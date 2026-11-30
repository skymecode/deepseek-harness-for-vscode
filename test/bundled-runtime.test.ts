import { describe, expect, it } from 'vitest'
import { parseNodeVersion, pnpmWrapper, supportsHarnessNode } from '../src/runtime/bundled-runtime.js'

describe('bundled runtime Node policy', () => {
  it('accepts the upstream Node range', () => {
    expect(parseNodeVersion('v24.22.3')).toEqual({ major: 24, minor: 22, patch: 3 })
    expect(supportsHarnessNode({ major: 22, minor: 19, patch: 0 })).toBe(false)
    expect(supportsHarnessNode({ major: 24, minor: 22, patch: 2 })).toBe(false)
    expect(supportsHarnessNode({ major: 24, minor: 22, patch: 3 })).toBe(true)
    expect(supportsHarnessNode({ major: 24, minor: 23, patch: 0 })).toBe(true)
    expect(supportsHarnessNode({ major: 25, minor: 0, patch: 0 })).toBe(false)
    expect(supportsHarnessNode({ major: 26, minor: 13, patch: 0 })).toBe(false)
    expect(supportsHarnessNode({ major: 26, minor: 13, patch: 1 })).toBe(true)
    expect(supportsHarnessNode({ major: 27, minor: 0, patch: 0 })).toBe(true)
  })

  it('provides pnpm launchers for POSIX and Windows VSIX packages', () => {
    expect(pnpmWrapper('darwin')).toEqual({
      filename: 'pnpm',
      content: '#!/bin/sh\nexec "$DSH_BUNDLED_NODE" "$DSH_BUNDLED_PNPM" "$@"\n',
      executable: true,
    })
    expect(pnpmWrapper('win32')).toEqual({
      filename: 'pnpm.cmd',
      content: '@echo off\r\n"%DSH_BUNDLED_NODE%" "%DSH_BUNDLED_PNPM%" %*\r\n',
      executable: false,
    })
  })
})
