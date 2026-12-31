import { create } from 'zustand';
import type { Task, Agent, Alert, UIMode } from '@abcc/shared';
import type { VoicePackId } from '../audio/voicePacks';
import type { ExecutionLog } from '../api/client';
import { DEFAULT_THEME } from '../themes/index';

// Bounded buffer for the global live log stream consumed by ToolLog and
// TokenBurnLog. WebSocket-driven; replaces the 10s HTTP polling pattern
// that previously caused OOM on the frontend.
const MAX_EXECUTION_LOG_BUFFER = 500;

interface Settings {
  toolLogOpenByDefault: boolean;
  minimapStyle: 'map' | 'timeline' | 'grid' | 'flow';
}

interface UIState {
  // Mode
  mode: UIMode;
  setMode: (mode: UIMode) => void;

  // Selection
  selectedTaskId: string | null;
  selectedAgentId: string | null;
  selectTask: (id: string | null) => void;
  selectAgent: (id: string | null) => void;

  // UI toggles
  sidebarCollapsed: boolean;
  toggleSidebar: () => void;
  alertsPanelOpen: boolean;
  toggleAlertsPanel: () => void;
  chatPanelOpen: boolean;
  toggleChatPanel: () => void;
  codeWindowOpen: boolean;
  toggleCodeWindow: () => void;
  toolLogOpen: boolean;
  toggleToolLog: () => void;
  settingsModalOpen: boolean;
  toggleSettingsModal: () => void;
  battlefieldEnabled: boolean;
  toggleBattlefield: () => void;
  battlefieldViewMode: 'isometric' | '3d';
  setBattlefieldViewMode: (mode: 'isometric' | '3d') => void;

  // Theme
  themeId: string;
  setTheme: (id: string) => void;

  // Settings
  settings: Settings;
  updateSettings: (settings: Partial<Settings>) => void;

  // Chat state
  activeChatAgentId: string | null;
  activeConversationId: string | null;
  setActiveChatAgent: (agentId: string | null) => void;
  setActiveConversation: (conversationId: string | null) => void;

  // Data
  tasks: Task[];
  agents: Agent[];
  alerts: Alert[];
  setTasks: (tasks: Task[]) => void;
  setAgents: (agents: Agent[]) => void;
  addAlert: (alert: Alert) => void;
  acknowledgeAlert: (id: string) => void;
  clearAlerts: () => void;

  // Real-time updates
  updateTask: (task: Task) => void;
  removeTask: (id: string) => void;
  updateAgent: (agent: Agent) => void;

  // Live execution-log stream (replaces frontend polling)
  executionLogs: ExecutionLog[];
  setExecutionLogs: (logs: ExecutionLog[]) => void;
  appendExecutionLog: (log: ExecutionLog) => void;

  // Metrics
  metrics: {
    totalApiCredits: number;
    totalTimeMs: number;
    totalIterations: number;
  };
  setMetrics: (metrics: Partial<UIState['metrics']>) => void;

  // Cost metrics
  costMetrics: {
    totalCost: number;
    byModelTier: {
      free: number;
      remote: number;
      haiku: number;
      sonnet: number;
      opus: number;
    };
    totalTokens: {
      input: number;
      output: number;
      total: number;
    };
    lastUpdated: Date | null;
  };
  updateCostMetrics: (metrics: Partial<UIState['costMetrics']>) => void;

  // Audio settings
  audioSettings: {
    muted: boolean;
    volume: number;
    selectedPack: VoicePackId;
  };
  setMuted: (muted: boolean) => void;
  setVolume: (volume: number) => void;
  setVoicePack: (packId: VoicePackId) => void;

  // Agent health tracking
  agentHealth: {
    [agentId: string]: {
      tokenBudget: {
        input: number;
        output: number;
        maxInput: number;
        maxOutput: number;
      };
      loopDetected: boolean;
      lastActionTime: number | null;
      averageResponseTime: number;
      actionCount: number;
    };
  };
  updateAgentHealth: (agentId: string, health: Partial<UIState['agentHealth'][string]>) => void;
  resetAgentHealth: (agentId: string) => void;

  // Validation status tracking (per-task)
  validationStatus: Record<string, {
    status: 'pending' | 'validating' | 'passed' | 'failed' | 'retrying';
    error?: string;
    retryPhase?: number;
    retryAttempt?: number;
    retryTier?: string;
  }>;
  setValidationStatus: (taskId: string, status: UIState['validationStatus'][string]) => void;
  clearValidationStatuses: () => void;

  // Budget tracking
  budget: {
    dailySpentCents: number;
    dailyLimitCents: number;
    allTimeSpentCents: number;
    percentUsed: number;
    isOverBudget: boolean;
    isWarning: boolean;
    claudeBlocked: boolean;
    avgCostPerTaskCents: number;
    todayTasks: number;
    burnRateCentsPerMin: number;
  };
  updateBudget: (budget: Partial<UIState['budget']>) => void;

  // Mission tracking
  missions: Record<string, {
    status: string;
    prompt?: string;
    subtaskCount?: number;
    completedCount?: number;
    failedCount?: number;
    reviewScore?: number;
    error?: string;
  }>;
  updateMission: (id: string, data: Partial<UIState['missions'][string]>) => void;
  clearMissions: () => void;

  // Live code window
  missionCodeFiles: Record<string, { language: string; code: string; subtaskTitle: string }>;
  setMissionCodeFile: (fileName: string, file: { language: string; code: string; subtaskTitle: string }) => void;
  clearMissionCodeFiles: () => void;

  // CTO clarification flow
  pendingClarification: { conversationId: string; questions: string[] } | null;
  setPendingClarification: (data: { conversationId: string; questions: string[] } | null) => void;

  // Chat quote/reply
  quotedMessage: { id: string; content: string; role: string } | null;
  setQuotedMessage: (msg: { id: string; content: string; role: string } | null) => void;

  // Loading states
  isLoading: {
    tasks: boolean;
    agents: boolean;
  };
  setLoading: (key: keyof UIState['isLoading'], value: boolean) => void;
}

export const useUIStore = create<UIState>((set) => ({
  // Mode
  mode: 'overseer',
  setMode: (mode) => set({ mode }),

  // Selection
  selectedTaskId: null,
  selectedAgentId: null,
  selectTask: (id) => set({ selectedTaskId: id }),
  selectAgent: (id) => set({ selectedAgentId: id }),

  // UI toggles
  sidebarCollapsed: false,
  toggleSidebar: () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),
  alertsPanelOpen: false,
  toggleAlertsPanel: () => set((state) => ({ alertsPanelOpen: !state.alertsPanelOpen })),
  chatPanelOpen: false,
  toggleChatPanel: () => set((state) => ({ chatPanelOpen: !state.chatPanelOpen })),
  codeWindowOpen: false,
  toggleCodeWindow: () => set((state) => ({ codeWindowOpen: !state.codeWindowOpen })),
  toolLogOpen: true,
  toggleToolLog: () => set((state) => ({ toolLogOpen: !state.toolLogOpen })),
  settingsModalOpen: false,
  toggleSettingsModal: () => set((state) => ({ settingsModalOpen: !state.settingsModalOpen })),
  battlefieldEnabled: true,
  toggleBattlefield: () => set((state) => ({ battlefieldEnabled: !state.battlefieldEnabled })),
  battlefieldViewMode: '3d',
  setBattlefieldViewMode: (mode) => set({ battlefieldViewMode: mode }),

  // Theme
  themeId: (() => {
    try {
      const stored = localStorage.getItem('abcc-theme');
      if (stored && (stored === 'battleclaw' || stored === 'classic')) return stored;
    } catch {}
    return DEFAULT_THEME;
  })(),
  setTheme: (id) => {
    document.documentElement.setAttribute('data-theme', id);
    localStorage.setItem('abcc-theme', id);
    set({ themeId: id });
  },

  // Settings
  settings: {
    toolLogOpenByDefault: true,
    minimapStyle: 'map',
  },
  updateSettings: (newSettings) =>
    set((state) => ({
      settings: { ...state.settings, ...newSettings },
    })),

  // Chat state
  activeChatAgentId: 'cto-01',
  activeConversationId: null,
  setActiveChatAgent: (agentId) => set({ activeChatAgentId: agentId }),
  setActiveConversation: (conversationId) => set({ activeConversationId: conversationId }),

  // Data
  tasks: [],
  agents: [],
  alerts: [],
  setTasks: (tasks) => set({ tasks }),
  setAgents: (agents) => set({ agents }),
  addAlert: (alert) =>
    set((state) => ({
      alerts: [{ ...alert, acknowledged: alert.acknowledged ?? false }, ...state.alerts].slice(0, 50), // Keep last 50
      // A note (a task was picked up) does not open the panel
      alertsPanelOpen: state.alertsPanelOpen || alert.severity !== 'info',
    })),
  acknowledgeAlert: (id) =>
    set((state) => ({
      alerts: state.alerts.map((a) =>
        a.id === id ? { ...a, acknowledged: true } : a
      ),
    })),
  clearAlerts: () => set({ alerts: [] }),

  // Real-time updates
  updateTask: (task) =>
    set((state) => ({
      tasks: state.tasks.some((t) => t.id === task.id)
        ? state.tasks.map((t) => (t.id === task.id ? task : t))
        : [...state.tasks, task],
    })),
  removeTask: (id) =>
    set((state) => ({
      tasks: state.tasks.filter((t) => t.id !== id),
      selectedTaskId: state.selectedTaskId === id ? null : state.selectedTaskId,
    })),
  updateAgent: (agent) =>
    set((state) => ({
      agents: state.agents.map((a) => (a.id === agent.id ? agent : a)),
    })),

  executionLogs: [],
  setExecutionLogs: (logs) =>
    set({ executionLogs: logs.slice(-MAX_EXECUTION_LOG_BUFFER) }),
  appendExecutionLog: (log) =>
    set((state) => {
      const next = [...state.executionLogs, log];
      return {
        executionLogs:
          next.length > MAX_EXECUTION_LOG_BUFFER
            ? next.slice(-MAX_EXECUTION_LOG_BUFFER)
            : next,
      };
    }),

  // Metrics
  metrics: {
    totalApiCredits: 0,
    totalTimeMs: 0,
    totalIterations: 0,
  },
  setMetrics: (metrics) =>
    set((state) => ({
      metrics: { ...state.metrics, ...metrics },
    })),

  // Cost metrics
  costMetrics: {
    totalCost: 0,
    byModelTier: {
      free: 0,
      remote: 0,
      haiku: 0,
      sonnet: 0,
      opus: 0,
    },
    totalTokens: {
      input: 0,
      output: 0,
      total: 0,
    },
    lastUpdated: null,
  },
  updateCostMetrics: (metrics) =>
    set((state) => ({
      costMetrics: {
        ...state.costMetrics,
        ...metrics,
        lastUpdated: new Date(),
      },
    })),

  // Audio settings
  audioSettings: {
    muted: false,
    volume: 0.7,
    selectedPack: 'tactical',
  },
  setMuted: (muted) =>
    set((state) => ({
      audioSettings: { ...state.audioSettings, muted },
    })),
  setVolume: (volume) =>
    set((state) => ({
      audioSettings: { ...state.audioSettings, volume },
    })),
  setVoicePack: (selectedPack) =>
    set((state) => ({
      audioSettings: { ...state.audioSettings, selectedPack },
    })),

  // Agent health tracking
  agentHealth: {},
  updateAgentHealth: (agentId, health) =>
    set((state) => ({
      agentHealth: {
        ...state.agentHealth,
        [agentId]: {
          ...(state.agentHealth[agentId] || {
            tokenBudget: { input: 0, output: 0, maxInput: 100000, maxOutput: 100000 },
            loopDetected: false,
            lastActionTime: null,
            averageResponseTime: 0,
            actionCount: 0,
          }),
          ...health,
        },
      },
    })),
  resetAgentHealth: (agentId) =>
    set((state) => {
      const newHealth = { ...state.agentHealth };
      delete newHealth[agentId];
      return { agentHealth: newHealth };
    }),

  // Validation status tracking
  validationStatus: {},
  setValidationStatus: (taskId, status) =>
    set((state) => ({
      validationStatus: {
        ...state.validationStatus,
        [taskId]: status,
      },
    })),
  clearValidationStatuses: () => set({ validationStatus: {} }),

  // Budget tracking
  budget: {
    dailySpentCents: 0,
    dailyLimitCents: 500, // $5.00 default
    allTimeSpentCents: 0,
    percentUsed: 0,
    isOverBudget: false,
    isWarning: false,
    claudeBlocked: false,
    avgCostPerTaskCents: 0,
    todayTasks: 0,
    burnRateCentsPerMin: 0,
  },
  updateBudget: (budget) =>
    set((state) => ({
      budget: { ...state.budget, ...budget },
    })),

  // Mission tracking
  missions: {},
  updateMission: (id, data) =>
    set((state) => ({
      missions: {
        ...state.missions,
        [id]: { ...state.missions[id], ...data },
      },
    })),
  clearMissions: () => set({ missions: {} }),

  // Live code window
  missionCodeFiles: {},
  setMissionCodeFile: (fileName, file) =>
    set((state) => ({
      missionCodeFiles: { ...state.missionCodeFiles, [fileName]: file },
    })),
  clearMissionCodeFiles: () => set({ missionCodeFiles: {} }),

  // CTO clarification flow
  pendingClarification: null,
  setPendingClarification: (data) => set({ pendingClarification: data }),

  // Chat quote/reply
  quotedMessage: null,
  setQuotedMessage: (msg) => set({ quotedMessage: msg }),

  // Loading states
  isLoading: {
    tasks: true,
    agents: true,
  },
  setLoading: (key, value) =>
    set((state) => ({
      isLoading: { ...state.isLoading, [key]: value },
    })),
}));
