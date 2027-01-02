import { Button } from './Button';

/** nothing: no try has changed anything, so there is nothing that a check could say */
export const closeWords = (nothing: boolean) =>
  nothing ? 'Nothing was changed for this task, so there is nothing to check. It is closed on your word.' : 'The checks run once more over everything the crew did. If they agree, the mission is won.';

/** The operator holds a task for done that the crew got stuck on. The checks have the last word. */
export function CloseIt({ strong, busy, nothing, onPress }: { strong: boolean; busy: boolean; nothing: boolean; onPress: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button strong={strong} disabled={busy} onClick={onPress}>
        Close it as done
      </Button>
      <span className="text-gray-300">{closeWords(nothing)}</span>
    </div>
  );
}

/** Other work went into the project in the same place, so this one does not fit any more, right or wrong */
export function DoItAgain({ moved, told, busy, onPress }: { moved: readonly string[]; /** the CTO has something to tell them */ told: boolean; busy: boolean; onPress: () => void }) {
  return (
    <div className="space-y-2">
      <p className="text-amber-200">This work does not fit into your project any more: {moved.join(', ')} was changed in the same place since the crew began. They can do it again, on what is there now{told && ', and are told what stands above'}.</p>
      <Button strong disabled={busy} onClick={onPress}>
        Do it again
      </Button>
    </div>
  );
}
