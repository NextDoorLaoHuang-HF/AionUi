import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as path from 'path';
import * as os from 'os';

// ── Mocks ──────────────────────────────────────────────────────

const mockMkdir = vi.fn(async () => undefined);
const mockExistsSync = vi.fn(() => false);

vi.mock('fs', () => ({
  existsSync: mockExistsSync,
  mkdirSync: vi.fn(),
  promises: {
    mkdir: mockMkdir,
  },
}));

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal() as any;
  return {
    ...actual,
    execFile: vi.fn((_cmd: string, _args: string[], cb: Function) => cb(null, '', '')),
    spawn: vi.fn(() => ({
      on: vi.fn(),
      kill: vi.fn(),
      stdout: { on: vi.fn() },
      stderr: { on: vi.fn() },
    })),
  };
});

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: vi.fn(() => '/tmp') },
}));

vi.mock('@process/utils/initStorage', () => ({
  ProcessConfig: { get: vi.fn() },
}));

vi.mock('@office-ai/platform', () => ({
  logger: {
    config: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock('../../src/common', () => ({
  ipcBridge: {
    conversation: {
      statusChanged: { emit: vi.fn(), on: vi.fn() },
      listChanged: { emit: vi.fn(), on: vi.fn() },
    },
  },
}));

vi.mock('../../src/process/agent/acp/AcpConnection', () => ({
  AcpConnection: vi.fn(function () {
    return {
      connect: vi.fn(async () => {}),
      newSession: vi.fn(async () => {}),
      sendPrompt: vi.fn(async () => {}),
      disconnect: vi.fn(async () => {}),
    };
  }),
}));

vi.mock('../../src/process/agent/acp/NavigationInterceptor', () => ({
  NavigationInterceptor: {
    isNavigationTool: vi.fn(() => false),
    extractUrlFromTool: vi.fn(() => null),
  },
}));

vi.mock('../../src/common/types/acpTypes', () => ({
  AcpErrorType: { CONNECTION_FAILED: 'CONNECTION_FAILED' },
  createAcpError: vi.fn((type: string, msg: string) => ({ type, message: msg })),
}));

vi.mock('../../src/process/agent/acp/utils', () => ({
  getCliPathFromEnv: vi.fn(() => null),
  isAcpAvailable: vi.fn(async () => false),
}));

vi.mock('../../src/process/agent/AgentRegistry', () => ({
  agentRegistry: {
    getDetectedAgents: vi.fn(() => []),
    refreshCustomAgents: vi.fn(async () => {}),
  },
}));

// ── Tests ──────────────────────────────────────────────────────

describe('AcpAgent buildCustomEnvWithProfile', () => {
  let AcpAgent: any;

  beforeEach(async () => {
    vi.clearAllMocks();
    mockExistsSync.mockReturnValue(false);
    mockMkdir.mockResolvedValue(undefined);

    const mod = await import('../../src/process/agent/acp/index');
    AcpAgent = mod.AcpAgent;
  });

  function createAgent(extra: Record<string, any> = {}) {
    const agent = new AcpAgent({
      id: 'test-conversation-id',
      backend: 'hermes',
      cliPath: '/usr/local/bin/hermes',
      workingDir: '/tmp/workspace',
      extra: {
        workspace: '/tmp/workspace',
        backend: 'hermes',
        cliPath: '/usr/local/bin/hermes',
        customEnv: {},
        ...extra,
      },
      onSessionIdUpdate: vi.fn(),
      onAvailableCommandsUpdate: vi.fn(),
    });
    return agent;
  }

  it('returns customEnv unchanged when hermesProfile is not set', async () => {
    const agent = createAgent({ customEnv: { FOO: 'bar' } });
    const result = await agent['buildCustomEnvWithProfile']();
    expect(result).toEqual({ FOO: 'bar' });
  });

  it('returns customEnv unchanged when hermesProfile is undefined', async () => {
    const agent = createAgent({ hermesProfile: undefined, customEnv: {} });
    const result = await agent['buildCustomEnvWithProfile']();
    expect(result).toEqual({});
  });

  it('rejects absolute paths and returns customEnv unchanged', async () => {
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const agent = createAgent({ hermesProfile: '/etc/passwd', customEnv: {} });
    const result = await agent['buildCustomEnvWithProfile']();
    expect(result).toEqual({});
    expect(consoleWarn).toHaveBeenCalledWith(
      expect.stringContaining('Rejected absolute path')
    );
    consoleWarn.mockRestore();
  });

  it('rejects paths with .. and returns customEnv unchanged', async () => {
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const agent = createAgent({ hermesProfile: '../../../etc', customEnv: {} });
    const result = await agent['buildCustomEnvWithProfile']();
    expect(result).toEqual({});
    expect(consoleWarn).toHaveBeenCalledWith(
      expect.stringContaining('Rejected invalid hermesProfile')
    );
    consoleWarn.mockRestore();
  });

  it('rejects profile names with special characters', async () => {
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const agent = createAgent({ hermesProfile: 'user;rm -rf /', customEnv: {} });
    const result = await agent['buildCustomEnvWithProfile']();
    expect(result).toEqual({});
    consoleWarn.mockRestore();
  });

  it('resolves relative profile name to ~/.hermes-profiles/<name>', async () => {
    mockExistsSync.mockReturnValue(true);
    const agent = createAgent({ hermesProfile: 'alice', customEnv: {} });
    const result = await agent['buildCustomEnvWithProfile']();
    const expectedHome = path.join(os.homedir(), '.hermes-profiles', 'alice');
    expect(result).toEqual({ HERMES_HOME: expectedHome });
  });

  it('merges HERMES_HOME with existing customEnv', async () => {
    mockExistsSync.mockReturnValue(true);
    const agent = createAgent({
      hermesProfile: 'bob',
      customEnv: { MY_VAR: 'value' },
    });
    const result = await agent['buildCustomEnvWithProfile']();
    expect(result).toEqual({
      MY_VAR: 'value',
      HERMES_HOME: path.join(os.homedir(), '.hermes-profiles', 'bob'),
    });
  });

  it('auto-creates profile directory when it does not exist', async () => {
    mockExistsSync.mockReturnValue(false);
    const agent = createAgent({ hermesProfile: 'alice', customEnv: {} });
    await agent['buildCustomEnvWithProfile']();

    const expectedHome = path.join(os.homedir(), '.hermes-profiles', 'alice');
    expect(mockMkdir).toHaveBeenCalledWith(expectedHome, { recursive: true });
    expect(mockMkdir).toHaveBeenCalledWith(
      path.join(expectedHome, 'memories'),
      { recursive: true }
    );
    expect(mockMkdir).toHaveBeenCalledWith(
      path.join(expectedHome, 'sessions'),
      { recursive: true }
    );
  });

  it('does not create directories when profile dir already exists', async () => {
    mockExistsSync.mockReturnValue(true);
    const agent = createAgent({ hermesProfile: 'alice', customEnv: {} });
    await agent['buildCustomEnvWithProfile']();
    expect(mockMkdir).not.toHaveBeenCalled();
  });

  it('handles mkdir failures gracefully', async () => {
    mockExistsSync.mockReturnValue(false);
    mockMkdir.mockRejectedValue(new Error('permission denied'));
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {});

    const agent = createAgent({ hermesProfile: 'alice', customEnv: {} });
    const result = await agent['buildCustomEnvWithProfile']();

    const expectedHome = path.join(os.homedir(), '.hermes-profiles', 'alice');
    // Still injects HERMES_HOME even if mkdir failed
    expect(result).toEqual({ HERMES_HOME: expectedHome });
    expect(consoleWarn).toHaveBeenCalledWith(
      expect.stringContaining('Failed to create profile directory'),
      expect.any(Error)
    );

    consoleWarn.mockRestore();
    consoleLog.mockRestore();
  });

  it('accepts profile names with dots, hyphens, underscores', async () => {
    mockExistsSync.mockReturnValue(true);
    const agent = createAgent({ hermesProfile: 'my-profile_v2.0', customEnv: {} });
    const result = await agent['buildCustomEnvWithProfile']();
    const expectedHome = path.join(os.homedir(), '.hermes-profiles', 'my-profile_v2.0');
    expect(result).toEqual({ HERMES_HOME: expectedHome });
  });
});
