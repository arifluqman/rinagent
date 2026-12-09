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
  }): void;
}

export const desktop: DesktopApi | undefined = (window as unknown as { rinagentDesktop?: DesktopApi }).rinagentDesktop;
