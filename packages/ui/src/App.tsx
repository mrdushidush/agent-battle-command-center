import { useEffect } from 'react';
import { CommandCenter } from './components/layout/CommandCenter';
import { useSocket } from './hooks/useSocket';
import { useAgents } from './hooks/useAgents';
import { useTasks } from './hooks/useTasks';
import { useUIStore } from './store/uiState';
import { audioManager } from './audio/audioManager';
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts';
import { ShortcutsHelp } from './components/shared/ShortcutsHelp';
import { isDemo } from './components/warroom/demo/isDemo';

function App() {
  const { connect, disconnect, isConnected } = useSocket();
  const { fetchAgents } = useAgents();
  const { fetchTasks } = useTasks();
  const { audioSettings } = useUIStore();

  // Initialize keyboard shortcuts with refresh callback
  const { shortcuts } = useKeyboardShortcuts({
    onRefresh: () => {
      fetchTasks();
      fetchAgents();
    },
  });

  useEffect(() => {
    if (isDemo()) {
      let stop = () => {};
      let gone = false;
      void import('./components/warroom/demo/demo').then(({ startDemo }) => {
        if (!gone) stop = startDemo();
      });
      return () => {
        gone = true;
        stop();
      };
    }

    connect();
    fetchAgents();
    fetchTasks();

    return () => {
      disconnect();
    };
  }, [connect, disconnect, fetchAgents, fetchTasks]);

  // Sync audio settings with audio manager
  useEffect(() => {
    audioManager.setMuted(audioSettings.muted);
    audioManager.setVolume(audioSettings.volume);
  }, [audioSettings.muted, audioSettings.volume]);

  return (
    <div className="h-screen w-screen overflow-hidden">
      <CommandCenter />
      {!isConnected && !isDemo() && (
        <div className="fixed bottom-4 right-4 bg-hud-amber/20 border border-hud-amber/50 text-hud-amber px-4 py-2 rounded-lg text-sm">
          Connecting to server...
        </div>
      )}
      <ShortcutsHelp shortcuts={shortcuts} />
    </div>
  );
}

export default App;
