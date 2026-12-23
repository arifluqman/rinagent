/**
 * Present only when RinAgent runs as the desktop app (see desktop/preload.cjs).
 * In a normal browser this is undefined and the web versions of these features are used.
 */
export interface DesktopApi {
  isDesktop: true;
  /** Windows' own "choose folder" dialog. Null if cancelled. */
  pickFolder(defaultPath?: string): Promise<string | null>;
  /** What Claude is doing, for the taskbar icon and notifications. */
  setStatus(status: {
    state: string; label: string; colors?: Record<string, string>;
    /** Notification titles in the member's manner, when Claude's voice is on. */
    voice?: { emoji: string; done: string; needsYou: string; error: string };
    /** The page sends its own notifications (per workspace tab) with notify(). */
    notifies?: boolean;
  }): void;
  /** A Windows notification (shown only when RinAgent isn't focused). Clicking it calls onActivate(workspaceId). */
  notify?(n: { title: string; body: string; workspaceId?: string; silent?: boolean }): void;
  onActivate?(cb: (workspaceId: string) => void): void;
}

export const desktop: DesktopApi | undefined = (window as unknown as { rinagentDesktop?: DesktopApi }).rinagentDesktop;
