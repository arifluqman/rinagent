import { LoadingComponent } from './loading.component';
import { TipDirective } from './tip.directive';
import { ChangeDetectorRef, Component, ElementRef, ViewChild, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { JsonPipe, NgTemplateOutlet } from '@angular/common';
import { AgentService, CommitNote, Entry, ImpactKind, MODE_NAMES, PermissionMode, SessionSummary, TurnFile, Workspace, ago, isOpen, toolSummary } from './agent.service';
import { Command, CommandBoxComponent } from './command-box.component';
import { SettingsPanelComponent } from './settings.component';
import { PerfPanelComponent } from './perf-panel.component';
import { CharacterEditorComponent } from './character-editor.component';
import { EDITORS, firstChangedLine, joinPath } from './editor';
import { OpenerService } from './opener.service';
import { SessionState, WorkspaceSession } from './session';
import { Clash, findClashes } from './clashes';
import { DiffViewComponent } from './diff-view.component';
import { MarkdownPipe } from './markdown.pipe';
import { ChangesPanelComponent, HelpPanelComponent, HistoryPanelComponent } from './panels.component';
import { MentionInputComponent } from './mention-input.component';
import { IconComponent, toolIcon } from './icon.component';
import { CodeMapPanelComponent } from './codemap.component';
import { MapViewComponent } from './map-view.component';
import { CodeMapService } from './codemap.service';
import { when } from './commits.component';
import type { IconName } from './icons';
import { QuestionCardComponent } from './question-card.component';
import { WorkspaceEditorComponent } from './workspace-editor.component';
import { TaskDialogComponent } from './task-dialog.component';
import { API_VERSION } from './version';
import { proposedPatch } from './proposed-patch';
import { COLOR_EMOJI, COLOR_HEX, ColorName } from './colors';
import { ThemePickerComponent } from './theme-picker.component';
import { ThemeService } from './theme.service';
import { setupTabStatus } from './tab-status';
import { desktop } from './desktop';
import { PromptImage, imageUrl } from './images';
import { PHRASE_EVERY_MS, WORKING_PHRASES, elapsed, withEllipsis } from './working';
import { THEMES } from './themes';
import { GREETING, STATUS_VERB, TWENTY_FIVE, isTwentyFive, motif } from './nightcord';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [FormsModule, TipDirective, LoadingComponent, CommandBoxComponent, SettingsPanelComponent, PerfPanelComponent, CharacterEditorComponent, JsonPipe, NgTemplateOutlet, MentionInputComponent, IconComponent, CodeMapPanelComponent, MapViewComponent, WorkspaceEditorComponent, TaskDialogComponent,
    DiffViewComponent, MarkdownPipe, QuestionCardComponent, ChangesPanelComponent, HistoryPanelComponent, HelpPanelComponent, ThemePickerComponent],
  template: `
    @if (serverProblem()) {
      <div class="stale">
        <app-icon name="triangle-alert" /> {{ serverProblem() }}
        @if (isDesktop) { Restart the RinAgent app, then } @else { Close any other RinAgent PowerShell windows, run <code>.\\start.ps1</code> again, then }
        <button (click)="reloadPage()">Reload this page</button>
      </div>
    }
    @if (wsColor()) { <div class="stripe" [style.background]="wsColor()" aria-hidden="true"></div> }
    <header>
      <span class="logo"><span class="star" aria-hidden="true">✻</span> <span class="word" [style.--logo]="logoGradient">RinAgent</span></span><span class="by" title="RinAgent, made by @heyakariin">@heyakariin</span>
      <div class="wtabs" role="tablist" aria-label="Open workspaces">
        @for (s of agent.tabs(); track s; let i = $index) {
          @let w = wsOf(s.workspaceId);
          <div class="wtab" role="tab" [class.on]="s === agent.active()" [attr.aria-selected]="s === agent.active()"
            [attr.data-state]="s.state()" tabindex="0" [style.--wcolor]="w?.color ? colorVar(w.color) : null"
            (click)="agent.activate(s)" (keydown.enter)="agent.activate(s)" (auxclick)="$event.button === 1 && closeTab(s)"
            draggable="true" (dragstart)="dragTab = s" (dragover)="$event.preventDefault()" (drop)="dropTab(i)"
            [title]="tabTitle(s, i)">
            <span class="st" [attr.data-s]="s.state()" aria-hidden="true">{{ stateMark(s.state()) }}</span>
            @if (themeOf(s.workspaceId); as th) { <span class="th" [title]="th.name + ' theme'">{{ th.emoji }}</span> }
            @if (w?.task) { <app-icon name="git-branch" /> }<span class="nm">{{ tabName(s.workspaceId) }}</span>
            @if (clashes()[s.workspaceId]; as cl) {
              <span class="clash" [title]="clashText(cl)"><app-icon name="triangle-alert" [label]="clashText(cl)" /></span>
            }
            @if (s.state() === 'working' && s.busySince()) { <span class="tm">{{ elapsedOf(s) }}</span> }
            @if (s === agent.active()) {
              <button class="ic" (click)="$event.stopPropagation(); editing.set(s.workspaceId)" [disabled]="s.busy()"
                [title]="s.busy() ? 'Wait for Claude to finish before changing folders' : 'Change this workspace\u2019s folders'" aria-label="Edit workspace"><app-icon name="pencil" /></button>
            }
            <button class="ic x" (click)="$event.stopPropagation(); closeTab(s)" [attr.aria-label]="'Close ' + tabName(s.workspaceId)"
              title="Close tab (middle-click works too)"><app-icon name="x" /></button>
          </div>
        }
      </div>
      <div class="plus-wrap">
        <button class="plus" (click)="$event.stopPropagation(); plusOpen.set(!plusOpen())" [attr.aria-expanded]="plusOpen()"
          title="Open another workspace, or make a new one" aria-label="Open a workspace"><app-icon name="plus" /></button>
        @if (plusOpen()) {
          <div class="plus-menu" role="menu" (click)="$event.stopPropagation()">
            @for (w of closedWorkspaces(); track w.id) {
              <button role="menuitem" (click)="plusOpen.set(false); open(w.id)" [class.task]="!!w.task">
                @if (w.task) { <app-icon name="git-branch" /> } @else { <app-icon name="folder" /> } {{ w.task ? w.task.name : w.name }}</button>
            } @empty { <span class="muted">Every workspace is open.</span> }
            @if (agent.tabs().length >= 4) {
              <p class="mem">{{ agent.tabs().length }} tabs are open. Each one you've sent a message in keeps its own Claude running
                in the background, roughly 150–300 MB of memory each. Close the ones you're not using if this computer slows down.</p>
            }
            <hr />
            <button role="menuitem" (click)="plusOpen.set(false); editing.set('')"><app-icon name="plus" /> New workspace…</button>
            @if (current() && !current()!.task) {
              <button role="menuitem" (click)="plusOpen.set(false); creatingTask.set(true)"
                title="A new branch + worktree in each repo, so Claude can work on it separately"><app-icon name="git-branch-plus" /> New task from {{ current()!.name }}…</button>
            }
          </div>
        }
      </div>
      <span class="spacer"></span>
      <button (click)="panel.set('changes')" [disabled]="!workspaceId()" title="Review uncommitted changes in every repo">
        <app-icon name="git-compare" /> Changes @if (dirtyCount()) { <span class="badge">{{ dirtyCount() }}</span> }
      </button>
      <button (click)="panel.set('history')" [disabled]="!workspaceId() || agent.busy()" title="Open an earlier conversation"><app-icon name="history" /> History</button>
      <button (click)="agent.newSession()" [disabled]="agent.busy() || !agent.active()" title="Start a fresh conversation"><app-icon name="message-square-plus" /> New session</button>
      <button (click)="openCommands()" class="cmdk" tip="Go to a tab, a conversation, a file or an action (Ctrl+K)" aria-label="Go to or do anything (Ctrl+K)"><app-icon name="command" /><kbd>Ctrl K</kbd></button>
      <button (click)="panel.set('help')" title="How to use RinAgent"><app-icon name="circle-help" /> Help</button>
      <button (click)="theme.focus.set(true)" title="Focus mode: hide these bars so the conversation gets the room (Ctrl+Shift+F)" aria-label="Focus mode">⤢</button>
      @if (twentyFive()) {
        <span class="tf" [title]="twentyFiveLine()" aria-label="It's 25:00">🕐 25:00</span>
      }
      <app-theme-picker (settings)="panel.set('settings')" (editCharacter)="characterEdit.set({ id: $event })" />
    </header>

    @if (characterEdit(); as ce) {
      <app-character-editor [id]="ce.id" (closed)="characterEdit.set(null)" />
    }

    @if (cmdOpen()) {
      <app-command-box [commands]="commands()" [searchFiles]="findFiles" [seed]="takeSeed" (mention)="composer?.insert($event)" (closed)="cmdOpen.set(false)" />
    }

    @if (agent.reconnect(); as r) {
      <div class="conn-bar" role="alert">
        <app-icon name="wifi-off" />
        <span>Lost the connection to RinAgent.
          @if (reconnectSecs(r.at) > 0) { Trying again in {{ reconnectSecs(r.at) }}s. } @else { Trying again… }
          Your conversation and what you've typed are kept.
          @if (r.tries >= 4) { <span class="muted">Is RinAgent still running? Start it again ({{ isDesktop ? 'reopen the app' : 'run start.ps1' }}); this page reconnects by itself.</span> }
        </span>
        <button (click)="agent.retryNow()">Try now</button>
      </div>
    } @else if (agent.reconnected()) {
      <div class="conn-bar ok" role="status"><app-icon name="refresh-cw" /> <span>Reconnected. Your next message carries on the conversation.</span></div>
    }

    @if (activeClashes().length) {
      <div class="clash-bar" role="status">
        <span><app-icon name="triangle-alert" /> {{ clashText(activeClashes()) }} Claude in both tabs could change the same files.</span>
        @if (current() && !current()!.task) {
          <button (click)="creatingTask.set(true)" title="A new branch in its own folder for each repo, so the two don't collide">New task instead</button>
        }
        <button class="x" (click)="dismissClash()" aria-label="Dismiss" title="Hide this until the tabs change"><app-icon name="x" /></button>
      </div>
    }
    @if (agent.active()) {
    <div class="subbar">
      <div class="roots">
        @for (r of agent.roots(); track r.alias) {
          <span class="root" [title]="r.label + ': ' + (r.branch ?? '') + '\n' + r.path">
            <b [style.color]="agent.aliasColors()[r.alias]">{{ r.label }}</b>
            @if (r.branch) {
              <span class="branch mono"><app-icon name="git-branch" /> {{ r.branch }}</span>
              @if (r.dirty) { <span class="dirty">●{{ r.dirty }}</span> }
            } @else { <span class="dirty">not a git repo</span> }
            @if (r.primary) { <span class="tag">cwd</span> }
          </span>
        }
      </div>
      @if (mapChip(); as mc) {
        <button class="mapchip" [attr.data-kind]="mc.kind" (click)="panel.set('codemap')" [tip]="mapChipTitle()">
          <span [class.spin]="mc.kind === 'building'"><app-icon [name]="mc.kind === 'building' ? 'refresh-cw' : mc.kind === 'stale' || mc.kind === 'error' ? 'triangle-alert' : 'map'" /></span>
          {{ mc.text }}
        </button>
      }
      <span class="spacer"></span>
      @if (agent.fileStatus(); as fs) {
        <button class="meter" (click)="agent.refreshFiles()" [disabled]="agent.refreshingFiles()" [title]="filesTooltip()"
          [attr.aria-label]="'Files available to mention: ' + fs.total + '. Click to refresh the list.'">
          <span class="at">&#64;</span> {{ fs.total.toLocaleString() }} {{ fs.total === 1 ? 'file' : 'files' }}
          @if (filesProblem()) { <span class="warn"><app-icon name="triangle-alert" /></span> }
          <span class="muted">· {{ fs.builtAt ? agoText(fs.builtAt) : 'listing…' }}</span>
          <span class="re" [class.spin]="agent.refreshingFiles() || fs.refreshing"><app-icon name="refresh-cw" /></span>
        </button>
      }
      <span class="model">{{ agent.model() }}</span>
      <span class="dot" [class.on]="agent.connected()" [title]="agent.connected() ? 'Connected' : 'Not connected to the RinAgent server'"></span>
    </div>
    <div class="convbar">
      <span class="conv-ic"><app-icon name="message-square" /></span>
      @if (renaming()) {
        <input #nameBox class="conv-input" [value]="agent.sessionTitle()" maxlength="120" aria-label="Conversation name"
          (keydown.enter)="saveName(nameBox.value)" (keydown.escape)="renaming.set(false); $event.stopPropagation()"
          (blur)="saveName(nameBox.value)" placeholder="Name this conversation" />
      } @else if (agent.sessionId()) {
        <button class="conv-name" [class.auto]="!agent.sessionTitleCustom()" (click)="startRename()"
          [title]="agent.sessionTitleCustom() ? 'Rename this conversation' : 'Named automatically. Click to give it your own name (History shows it too)'">
          {{ agent.sessionTitle() || 'Untitled conversation' }}<span class="conv-edit"><app-icon name="pencil" /></span></button>
      } @else {
        <span class="conv-name auto" title="It gets a name after your first message">New conversation</span>
      }
      @if (convStats(); as st) { <span class="conv-meta">{{ st }}</span> }
      @if (renameError()) { <span class="conv-err" role="alert">{{ renameError() }}</span> }
    </div>
    }

    @if (theme.focus()) {
      <div class="unfocus">
        @if (agent.tabs().length > 1) {
          <div class="fdots" role="tablist" aria-label="Open workspaces">
            @for (s of agent.tabs(); track s; let i = $index) {
              <button class="fdot" role="tab" [class.on]="s === agent.active()" [attr.aria-selected]="s === agent.active()"
                [attr.data-s]="s.state()" (click)="agent.activate(s)" [title]="tabTitle(s, i)" [attr.aria-label]="tabTitle(s, i)"></button>
            }
          </div>
        }
        <button (click)="panel.set('changes')" [disabled]="!workspaceId()" title="Review uncommitted changes in every repo">
          <app-icon name="git-compare" /> Changes @if (dirtyCount()) { <span class="badge">{{ dirtyCount() }}</span> }
        </button>
        <button (click)="theme.focus.set(false)" title="Show the top bars again (Ctrl+Shift+F)">⤡ Exit focus</button>
      </div>
    }
    @if (opener.pending(); as p) {
      <div class="pick-backdrop" (click)="opener.cancel()" (keydown.escape)="opener.cancel()">
        <div class="pick" role="dialog" aria-modal="true" aria-labelledby="pick-title" (click)="$event.stopPropagation()">
          <h3 id="pick-title">Open <span class="mono">{{ baseName(p.file) }}</span>@if (p.line) { at line {{ p.line }} } in…</h3>
          <div class="pick-list">
            @for (ed of editors; track ed.id; let i = $index) {
              @let missing = ed.via === 'server' && !!opener.found() && !isFound(ed.id);
              <button (click)="opener.choose(ed.id)" [disabled]="missing" [attr.autofocus]="i === 0 ? '' : null"
                [title]="missing ? ed.name + ' wasn\u2019t found on this computer' : ed.note ? ed.name + ': ' + ed.note : 'Open in ' + ed.name">
                <span>{{ ed.name }}</span>
                @if (missing) { <span class="muted">not found</span> }
                @else if (ed.via === 'server' && !opener.found()) { <span class="muted">checking…</span> }
                @else if (ed.note && p.line) { <span class="muted">{{ ed.note }}</span> }
              </button>
            }
          </div>
          @if (p.root) {
            <label class="pick-remember"><input type="checkbox" [checked]="opener.remember()" (change)="opener.remember.set($any($event.target).checked)" />
              Always use this for <b>{{ p.root.label || p.root.alias }}</b></label>
          }
          <div class="pick-foot"><span class="muted">Change this later under <b>Open files in</b> in the theme menu.</span>
            <button (click)="opener.cancel()">Cancel</button></div>
        </div>
      </div>
    }
    @if (opener.message(); as m) { <div class="open-msg" role="alert">{{ m }}</div> }
    @else if (opener.launching(); as l) {
      <div class="open-note" role="status">
        @if (!l.sent) {
          <app-loading [label]="(l.again ? 'Still opening ' : 'Opening ') + l.file + ' in ' + l.editor" [since]="l.since" />
        } @else {
          <app-icon name="external-link" />
          <span>{{ l.again ? 'Already sent to ' + l.editor + '. It can take a few seconds to appear.' : 'Sent to ' + l.editor + (l.quick ? '.' : '. It can take a few seconds to appear.') }}</span>
        }
      </div>
    }
    @if (nightNote(); as n) {
      <div class="night" role="status">
        <span>{{ n }}</span>
        <button (click)="dismissNight()" aria-label="Dismiss" title="Dismiss for tonight"><app-icon name="x" /></button>
      </div>
    }
    <main #scroller [class.motif]="!agent.entries().length && !!workspaceId() && !agent.opening()" [style.--motif]="motifBg()"
      [class.opening]="!!agent.opening()" [attr.aria-busy]="!!agent.opening()">
      @if (searchOpen()) {
        <div class="search-wrap">
          <div class="searchbar" role="search">
            <app-icon name="search" />
            <input #findBox [value]="searchQ()" (input)="setSearch(findBox.value)" (keydown)="searchKey($event)"
              placeholder="Search this conversation" aria-label="Search this conversation" spellcheck="false" />
            <span class="count" aria-live="polite">@if (searchQ().trim()) { {{ searchMatches().length ? (searchPos() + 1) + ' of ' + searchMatches().length : 'No matches' }} }</span>
            <button class="ic" (click)="stepSearch(-1)" [disabled]="!searchMatches().length" aria-label="Previous match (Shift+Enter)"><app-icon name="chevron-up" /></button>
            <button class="ic" (click)="stepSearch(1)" [disabled]="!searchMatches().length" aria-label="Next match (Enter)"><app-icon name="chevron-down" /></button>
            <button class="ic" (click)="closeSearch()" aria-label="Close search (Esc)"><app-icon name="x" /></button>
          </div>
        </div>
      }
      @if (agent.opening(); as o) {
        <div class="opening-wrap">
          <div class="opening-card" role="status">
            <span class="oc-ico"><app-icon name="history" /></span>
            <div class="oc-body">
              <div class="oc-title">Opening {{ o.title ? '\u201C' + o.title + '\u201D' : 'the conversation' }}</div>
              @if (!o.total) {
                <app-loading label="Reading the conversation" [since]="o.since" />
              } @else {
                <app-loading label="Drawing its steps" [count]="openingCount(o)" [since]="o.since" />
              }
              <div class="oc-bar" [class.reading]="!o.total"><i [style.width.%]="o.total ? (o.done / o.total) * 100 : 0"></i></div>
            </div>
          </div>
        </div>
      }
      @if (!agent.entries().length && !agent.opening()) {
        @if (workspaceId()) {
          <div class="greet">
            @if (theme.persona()) { <span class="greet-emoji" aria-hidden="true">{{ theme.current().emoji }}</span> }
            <p class="greet-line">{{ greeting() }}</p>
            <p class="hint">Use <b>&#64;</b> to point at a file in any of this workspace's folders, or paste a screenshot.
              New here? Click <b>Help</b> at the top right.</p>
          </div>
        } @else if (workspaces().length) {
          <div class="greet">
            <p class="greet-line">No workspace open.</p>
            <div class="open-list">
              @for (w of ordered(); track w.id) { <button (click)="open(w.id)">@if (w.task) { <app-icon name="git-branch" /> } @else { <app-icon name="folder" /> } {{ w.task ? w.task.name : w.name }}</button> }
            </div>
            <p class="hint">Open one, or several: each gets its own tab, and they can all work at once.</p>
          </div>
        } @else { <p class="hint">Set up a workspace to begin.</p> }
      }
      @if (hiddenEarlier(); as n) {
        <div class="earlier">
          <button (click)="showEarlier()" [tip]="'Long conversations show their latest part, so the page stays quick. This adds ' + earlierStep(n) + ' more.'">
            <app-icon name="history" /> Show earlier steps ({{ n.toLocaleString() }})</button>
        </div>
      }
      @for (item of shown(); track item.key) {
        @if (item.group; as g) {
          <div class="entry">
            <button type="button" class="fold" [class.open]="expanded().has(item.key)" (click)="toggleFold(item.key)"
              [attr.aria-expanded]="expanded().has(item.key)" [title]="expanded().has(item.key) ? 'Fold these steps' : 'Show each step'">
              <span class="tri" aria-hidden="true">▸</span>
              <span class="ficons">@for (n of foldIcons(g); track n) { <app-icon [name]="n" /> }</span>
              <span>{{ g.summary }}</span>
              @if (g.added || g.removed) { <span class="plus">+{{ g.added }}</span> <span class="minus">−{{ g.removed }}</span> }
              @if (g.failed) { <span class="minus">· {{ g.failed }} failed</span> }
            </button>
          </div>
          @if (expanded().has(item.key)) {
            <div class="folded" animate.enter="open-anim" animate.leave="close-anim">
              @for (e of g.entries; track $index) { <ng-container *ngTemplateOutlet="entryTpl; context: { $implicit: e }" /> }
            </div>
          }
        } @else {
          <ng-container *ngTemplateOutlet="entryTpl; context: { $implicit: item.entry }" />
        }
      }
      <ng-template #entryTpl let-e>
        <div class="entry" [attr.data-i]="entryIndex().get(e)" [class.hit]="searchHit() === entryIndex().get(e)" [class.enter]="!e.quiet && e.kind !== 'permission' && e.kind !== 'question'"
             [class.attention]="!e.quiet && ((e.kind === 'permission' && !e.answered) || (e.kind === 'question' && !e.answers))">
        @switch (e.kind) {
          @case ('user') {
            <div class="user">&gt; {{ e.text }}
              @if (e.images?.length) {
                <div class="shots">
                  @for (img of e.images; track $index) {
                    <button type="button" class="shot" [class.big]="bigShot() === img.data" (click)="bigShot.set(bigShot() === img.data ? '' : img.data)"
                      [title]="bigShot() === img.data ? 'Click to shrink' : 'Click to enlarge'"><img [src]="imgUrl(img)" alt="Picture sent with this message" /></button>
                  }
                </div>
              }
            </div>
          }
          @case ('text') {
            <div class="text" [class.live]="e.live"><span class="bullet" [class.emoji]="!!theme.persona()">{{ theme.persona() ? theme.current().emoji : '⏺' }}</span><div class="md" [innerHTML]="e.text | markdown"></div></div>
          }
          @case ('tool') {
            <div class="tool" [class.err]="e.isError">
              <div class="tool-head" (click)="agent.toggle(e)">
                <span class="state">{{ e.result === undefined ? '◌' : e.isError ? '✗' : '✓' }}</span>
                <span class="tic"><app-icon [name]="toolIcon(e.name)" /></span><b>{{ e.name }}</b> <span class="muted mono">{{ e.diff?.path ?? summary(e.name, e.input) }}</span>
                @if (e.diff) {
                  <span class="stats">@if (e.diff.created) { <span class="muted">new file</span> }
                    <span class="plus">+{{ e.diff.added }}</span> <span class="minus">−{{ e.diff.removed }}</span></span>
                }
                @if (fileOf(e.input) && theme.editor() !== 'off') {
                  <button class="open" [class.push]="!e.diff" (click)="$event.stopPropagation(); openTool(e)"
                    title="Open in your editor{{ e.diff ? ', at the first change' : '' }}"><app-icon name="external-link" /> Open</button>
                }
              </div>
              @if (isOpen(e)) {
                <div class="tool-body" animate.enter="open-anim" animate.leave="close-anim">
                @if (e.diff) {
                  <app-diff-view [patch]="e.diff.patch" [path]="e.diff.path" [openPath]="fileOf(e.input)" />
                } @else if (proposed(e.input)) {
                  <app-diff-view [patch]="proposed(e.input)!" [path]="e.input.file_path" [openPath]="fileOf(e.input)" />
                } @else {
                  <pre>{{ e.input | json }}</pre>
                }
                @if (e.result !== undefined && (!e.diff || e.isError)) { <pre class="result">{{ e.result }}</pre> }
                </div>
              }
            </div>
          }
          @case ('permission') {
            <div class="perm">
              @if (e.toolName === 'ExitPlanMode') {
                <div><b>Claude's plan is ready.</b><span class="muted">&nbsp;Approve it to let Claude start making changes.</span></div>
                @if (e.input?.plan) {
                  <div class="plan md" [innerHTML]="e.input.plan | markdown: 'doc'"></div>
                  @if (e.input.planFile) { <div class="plan-src muted">From Claude's plan file <span class="mono">{{ e.input.planFile }}</span></div> }
                } @else {
                  <div class="plan missing">
                    Claude asked to leave plan mode but didn't include the plan, and no plan file from this conversation was found.
                    You can <b>Keep planning</b> and ask Claude to show the plan here, or look in
                    <span class="mono">{{ (e.input?.planDirs ?? ['~/.claude/plans']).join(' or ') }}</span>.
                  </div>
                }
              } @else {
                <div>Allow <span class="tic"><app-icon [name]="toolIcon(e.toolName)" /></span><b>{{ e.toolName }}</b>? <span class="muted mono">{{ summary(e.toolName, e.input) }}</span></div>
                @if (proposed(e.input)) {
                  <app-diff-view class="preview" [patch]="proposed(e.input)!" [path]="e.input.file_path"
                    [openPath]="e.toolName === 'Write' ? undefined : fileOf(e.input)" />
                } @else if (e.input?.command) {
                  <pre class="cmd">{{ e.input.command }}</pre>
                }
              }
              @if (e.answered) {
                <span class="muted">→ {{ e.toolName === 'ExitPlanMode'
                  ? (e.answered === 'allow' ? 'plan approved' : 'kept planning')
                  : (e.answered === 'allow' ? 'allowed' : 'denied') }}@if (e.alwaysChosen) {, and won't ask again: {{ e.alwaysChosen.label }} {{ e.alwaysChosen.scope }}}</span>
              } @else if (e.toolName === 'ExitPlanMode') {
                <div class="perm-actions">
                  <button (click)="agent.answer(e, true)">Approve plan <kbd>A</kbd></button>
                  <button (click)="agent.answer(e, false)">Keep planning <kbd>D</kbd></button>
                  <span class="muted">To change the plan, click Keep planning and type what to change.</span>
                </div>
              } @else {
                <div class="perm-actions">
                  <button class="allow" (click)="agent.answer(e, true)">Allow <kbd>A</kbd></button>
                  @for (a of e.always ?? []; track a.index; let first = $first) {
                    <button class="always" (click)="agent.answer(e, true, a)" [title]="'Allow this, and stop asking: ' + a.label + ' ' + a.scope">
                      {{ a.label }} <span class="scope">{{ a.scope }}</span>@if (first) { <kbd>Shift+A</kbd> }
                    </button>
                  }
                  <button (click)="agent.answer(e, false)">Deny <kbd>D</kbd></button>
                  <span class="kbd-hint">While typing: <kbd>Alt+Y</kbd> allow · <kbd>Alt+N</kbd> deny</span>
                </div>
              }
            </div>
          }
          @case ('question') {
            <app-question-card [questions]="e.questions" [answered]="e.answers" (reply)="agent.answerQuestion(e, $event)" />
          }
          @case ('done') {
            <div class="done muted">
              {{ e.isError ? 'Finished with error' : 'Done' }}
              @if (e.durationMs) { · {{ (e.durationMs / 1000).toFixed(1) }}s }
              @if (e.costUsd !== undefined || e.sessionCostUsd) {
                <span class="cost" [title]="costTitle(e)">
                  @if (e.costUsd !== undefined) { · \${{ e.costUsd.toFixed(4) }} this reply }
                  @if (e.sessionCostUsd) { · \${{ e.sessionCostUsd.toFixed(4) }} conversation so far }
                </span>
              }
            </div>
          }
          @case ('error') { <div class="error">✗ {{ e.text }}</div> }
          @case ('reaction') { <div class="reaction"><span aria-hidden="true">{{ e.emoji }}</span> {{ e.text }}</div> }
          @case ('compact') {
            <div class="compact-line" [class.failed]="e.state === 'failed'" role="status">
              <span class="ico" [class.spin]="e.state === 'running'">⟲</span>
              @switch (e.state) {
                @case ('running') {
                  {{ e.trigger === 'auto' ? 'Auto-compacting' : 'Compacting' }} the conversation{{ e.tokens ? ' (' + tokens(e.tokens) + ' tokens)' : '' }}…
                  <span class="muted">Claude is writing a summary to continue from. Esc to cancel.</span>
                }
                @case ('done') {
                  {{ e.trigger === 'auto' ? 'Auto-compacted' : e.trigger === 'claude' ? 'Claude Code compacted' : 'Compacted' }} the conversation@if (e.before) {: {{ tokens(e.before) }} → {{ e.after ? tokens(e.after) : 'a summary' }} tokens}.
                  @if (e.costUsd) { <span class="muted">· \${{ e.costUsd.toFixed(4) }}</span> }
                  @if (e.trigger === 'claude') { <span class="muted">It was close to the limit.</span> }
                }
                @case ('failed') { Couldn't compact: {{ e.error }} }
              }
            </div>
          }
          @case ('impact') {
            <div class="impact-note" role="note">
              <span class="ico"><app-icon name="triangle-alert" /></span>
              <div>
                <div>Claude is committing in <b>{{ e.note.repo }}</b>, and {{ e.note.items.length === 1 ? 'a change' : e.note.items.length + ' changes' }} in it {{ e.note.items.length === 1 ? 'is' : 'are' }} used from {{ noteRepos(e.note) }}:</div>
                <ul>
                  @for (i of e.note.items; track i.name) {
                    <li><span class="mono">{{ i.name }}</span> <span class="muted">{{ noteKind(i.kind) }}, used by {{ i.places.join(', ') }}</span></li>
                  }
                </ul>
                <div class="muted">{{ noteStatus(e.note) }} Claude was told too. The commit isn't blocked.</div>
              </div>
            </div>
          }
          @case ('turn') {
            <div class="turn">
              <span class="muted">Changed {{ e.files.length }} {{ e.files.length === 1 ? 'file' : 'files' }}</span>
              @for (f of e.files; track f.alias + f.path) {
                @if (existsNow(f, isUndone(e, f)) && theme.editor() !== 'off') {
                  <button class="chip" [class.undone]="isUndone(e, f)" [attr.data-s]="f.status" (click)="openTurnFile(f)"
                    [title]="f.alias + ':' + f.path + ' (' + f.status + (isUndone(e, f) ? ', undone' : '') + ') — open in your editor'">
                    <span class="mark">{{ mark(f.status) }}</span>{{ nameOf(f.path) }}</button>
                } @else {
                  <span class="chip off" [class.undone]="isUndone(e, f)" [attr.data-s]="f.status"
                    [title]="f.alias + ':' + f.path + ' (' + f.status + (isUndone(e, f) ? ', undone' : '') + ')'">
                    <span class="mark">{{ mark(f.status) }}</span>{{ nameOf(f.path) }}</span>
                }
              }
              <button class="undo" (click)="agent.undoTurn(e, !!e.undone)" [disabled]="agent.busy() || e.working"
                [title]="e.undone ? 'Re-apply the changes Claude made in this turn' : 'Put these files back the way they were before this turn. Your own later edits are kept.'">
                {{ e.working ? 'Working…' : e.undone ? '↷ Redo' : '↶ Undo this turn' }}</button>
              @if (e.result; as r) {
                <div class="undo-result">
                  @if (r.restored.length) { {{ r.redo ? 'Re-applied' : 'Put back' }} {{ r.restored.length }} {{ r.restored.length === 1 ? 'file' : 'files' }}. }
                  @else if (!r.skipped.length && !r.failed.length) { Nothing to put back. }
                  @if (r.skipped.length) {
                    <span class="warn">Left alone because they've changed since: {{ names(r.skipped) }}.</span>
                  }
                  @if (r.failed.length) { <span class="err">Couldn't restore: {{ failedText(r.failed) }}.</span> }
                </div>
              }
            </div>
          }
        }
        </div>
      </ng-template>
      @if (agent.busy()) {
        <div class="working enter"><span class="spin" aria-hidden="true">✻</span>
          <!-- keyed by the phrase, so each new phrase slides in -->
          @for (w of [working().phrase]; track w) { <span class="phrase">{{ w }}</span> }
          <span class="secs">{{ working().time }}</span></div>
      }
    </main>

    @if (agent.active()) {
    <footer [style.--ws]="wsColor() || 'var(--border)'" [class.colored]="!!wsColor()">
      @if (current()) {
        <span class="target" title="Your message goes to this {{ current()!.task ? 'task' : 'workspace' }}">
          Typing into <b>{{ current()!.task ? current()!.task!.name : current()!.name }}</b>
        </span>
      }
      @if (agent.modeNote()) {
        <div class="mode-note" role="status"><app-icon name="triangle-alert" /> {{ agent.modeNote() }} <button class="x" (click)="agent.clearModeNote()" aria-label="Dismiss"><app-icon name="x" /></button></div>
      }
      @if (agent.queued(); as q) {
        <div class="queued" role="status">
          <app-icon name="clock" />
          <div class="q-body">
            <div class="q-head">Queued: sends when Claude finishes</div>
            <div class="q-text">{{ q.text || '(pictures only)' }}@if (q.images?.length) { <span class="muted"> · {{ q.images!.length }} picture{{ q.images!.length === 1 ? '' : 's' }}</span> }</div>
          </div>
          <button (click)="editQueued()" tip="Put it back in the message box to change it">Edit</button>
          <button (click)="agent.stopAndSend()" tip="Stop Claude now; this message goes out as soon as it has stopped">Stop and send now</button>
          <button class="x" (click)="agent.clearQueued()" aria-label="Cancel the queued message" tip="Cancel the queued message"><app-icon name="x" /></button>
        </div>
      }
      <app-mention-input #input [disabled]="!agent.connected() || !!agent.opening()" (submitted)="send($event)" [beforeSend]="checkSend" (changed)="draftChanged()"
        [placeholder]="agent.busy() ? (agent.queued() ? 'Add to the queued message…' : 'Claude is working. Type your next message: it goes out when Claude finishes…') : ''" />
      @if (ctx(); as c) {
        <div class="ctxmeter" [class.warn]="c.level === 'warn'" [class.over]="c.level === 'over'" [title]="c.title">
          <div class="ctx-top">
            <span class="ctx-label">Context</span>
            <span class="ctx-num">{{ tokens(c.used) }}</span><span class="muted">/ {{ tokens(c.limit) }}</span>
            <button class="compact" (click)="agent.compact()" [disabled]="agent.busy() || c.used < 30000"
              [title]="c.used < 30000 ? 'Nothing worth compacting yet' : 'Replace the conversation so far with a summary, so each message sends less'">Compact</button>
          </div>
          <div class="ctx-bar" role="meter" [attr.aria-valuenow]="c.used" [attr.aria-valuemax]="c.limit" aria-label="Conversation size">
            <span [style.width.%]="c.pct"></span>
          </div>
        </div>
      }
      <div class="mode" [title]="modeTooltip()">
        <button type="button" role="switch" class="switch" [attr.aria-checked]="autoOn()" [class.on]="autoOn()"
          [class.busy]="agent.modeSwitching()" [disabled]="!agent.connected() || agent.modeSwitching()"
          (click)="toggleAuto()" aria-label="Auto mode">
          <span class="knob"></span>
        </button>
        <span class="mode-label">
          <b>Auto</b>
          <span class="muted">@if (!agent.modeSwitching()) { <app-icon [name]="modeIcon()" /> } {{ agent.modeSwitching() ? 'switching…' : autoOn() ? 'Claude decides' : modeName(agent.mode()) }}</span>
        </span>
      </div>
      @if (agent.busy()) {
        <span class="who" role="status">{{ footerStatus() }}</span>
        <button class="stop" (click)="agent.interrupt()">Stop (Esc)</button>
      }
    </footer>
    }

    @if (editing() !== null) {
      <app-workspace-editor [workspaceId]="editing() || undefined" [canCancel]="workspaces().length > 0"
        (closed)="editorClosed($event)" />
    }
    @switch (panel()) {
      @case ('changes') { <app-changes-panel (closed)="panel.set(null)" (around)="mapView.set($event)" (ask)="askFromChanges($event)" /> }
      @case ('settings') { <app-settings-panel (closed)="panel.set(null)" (perf)="panel.set('perf')" /> }
      @case ('perf') { <app-perf-panel (closed)="panel.set(null)" /> }
      @case ('history') { <app-history-panel (closed)="panel.set(null)" (pick)="resume($event)" /> }
      @case ('help') { <app-help-panel (closed)="panel.set(null)" /> }
      @default {}
    }
    @if (mapView(); as mv) {
      <app-map-view [wsId]="workspaceId()" [query]="mv.q" [startDepth]="mv.depth" (closed)="mapView.set(null)" (ask)="askFromMap($event)" />
    }
    @switch (panel()) {
      @case ('codemap') {
        <app-codemap-panel [wsId]="workspaceId()" [name]="tabName(workspaceId())" [enabled]="!!wsOf(workspaceId())?.codeMap"
          (closed)="panel.set(null)" (changed)="refreshList()" (around)="panel.set(null); mapView.set($event)" />
      }
    }
    @if (creatingTask() && current()) {
      <app-task-dialog [workspaceId]="current()!.id" [workspaceName]="current()!.name" (closed)="taskClosed($event)" />
    }
  `,
  styles: [`
    :host { display: flex; flex-direction: column; height: 100vh; --dock: min(var(--dock-w, 460px), calc(100vw - 420px)); }
    :host.docked { padding-right: var(--dock); }
    :host.docked header { flex-wrap: wrap; row-gap: 6px; }
    :host.focus header, :host.focus .subbar, :host.focus .convbar { display: none; }
    :host.focus main { padding-top: 40px; }
    .fdots { display: flex; align-items: center; gap: 5px; padding: 0 8px; border-radius: 8px; background: var(--panel); border: 1px solid var(--border); }
    .unfocus .fdot { flex: none; box-sizing: border-box; width: 10px; height: 10px; min-width: 0; min-height: 0; padding: 0; cursor: pointer; border-radius: 50%; border: 1.5px solid var(--muted); background: transparent; opacity: .7; }
    .unfocus .fdot.on { opacity: 1; border-color: var(--heading); background: var(--heading); }
    .unfocus .fdot[data-s="working"] { border-color: var(--accent); animation: pulse-dot 1.4s ease-in-out infinite; }
    .unfocus .fdot[data-s="needs-you"] { border-color: var(--yellow); background: var(--yellow); opacity: 1; }
    .unfocus .fdot[data-s="done"] { border-color: var(--green); background: var(--green); }
    .unfocus .fdot[data-s="error"], .unfocus .fdot[data-s="disconnected"] { border-color: var(--red); background: var(--red); }
    .unfocus { position: fixed; top: 8px; right: 12px; z-index: 7; display: flex; gap: 6px; }
    :host.docked .unfocus { right: calc(var(--dock) + 12px); }
    .unfocus button { font-size: 12px; padding: 2px 10px; background: color-mix(in srgb, var(--panel) 85%, transparent); }
    .mode { display: flex; align-items: center; gap: 8px; padding-bottom: 4px; white-space: nowrap; }
    .switch { position: relative; width: 34px; height: 20px; padding: 0; border-radius: 999px; flex: none;
      background: var(--panel-2); border: 1px solid var(--border); transition: background-color .18s ease, border-color .18s ease; }
    .switch .knob { position: absolute; top: 2px; left: 2px; width: 14px; height: 14px; border-radius: 50%;
      background: var(--muted); transition: transform .18s cubic-bezier(.2,.7,.3,1), background-color .18s ease; }
    .switch.on { background: color-mix(in srgb, var(--accent) 30%, var(--panel-2)); border-color: var(--accent); }
    .switch.on .knob { transform: translateX(14px); background: var(--accent); }
    .switch.busy .knob { opacity: .6; }
    .mode-label { display: flex; flex-direction: column; line-height: 1.15; font-size: 12px; }
    .mode-label b { color: var(--heading); font-weight: 600; }
    .mode-label .muted { color: var(--muted); font-size: 11px; }
    .mode-note { position: absolute; left: 14px; right: 14px; bottom: calc(100% + 16px); z-index: 4; display: flex; gap: 8px; align-items: center;
      padding: 6px 10px; font-size: 12.5px; border: 1px solid var(--yellow); border-radius: 8px;
      background: color-mix(in srgb, var(--yellow) 10%, var(--panel)); animation: rin-enter 160ms ease-out; }
    .mode-note .x { margin-left: auto; padding: 0 6px; font-size: 11px; }
    .stale { padding: 8px 14px; background: color-mix(in srgb, var(--red) 14%, transparent); border-bottom: 1px solid var(--red); color: var(--text); }
    .stale code { color: var(--yellow); }
    .stale button { margin-left: 4px; }
    header { display: flex; align-items: center; gap: 12px; padding: 8px 14px; background: var(--panel); border-bottom: 1px solid var(--border); flex-wrap: nowrap; white-space: nowrap; }
    .logo { color: var(--accent); font-weight: bold; font-size: 18px; letter-spacing: .01em; line-height: 1; }
    .logo .star { font-size: 17px; }
    /* "RinAgent" runs through the four members' colours: Kanade, Mafuyu, Ena, Mizuki */
    .logo .word { background: var(--logo); -webkit-background-clip: text; background-clip: text; color: transparent; }
    .by { color: var(--muted); font-size: 11.5px; margin-left: -4px; opacity: .8; align-self: center; padding-top: 3px; }
    @media (max-width: 900px) { .by { display: none; } }
    .mapchip { display: inline-flex; align-items: center; gap: 6px; padding: 1px 9px; font-size: 12px; border-radius: 12px; color: var(--muted);
      background: transparent; border: 1px solid var(--border); white-space: nowrap; }
    .mapchip:hover { color: var(--heading); border-color: var(--accent); }
    .mapchip[data-kind="ok"] { color: var(--text); }
    .mapchip[data-kind="building"] { color: var(--accent); }
    .mapchip[data-kind="stale"] { color: var(--yellow); border-color: color-mix(in srgb, var(--yellow) 45%, var(--border)); }
    .mapchip[data-kind="error"] { color: var(--red); }
    .convbar { display: flex; align-items: center; gap: 8px; min-width: 0; padding: 2px 14px 3px; font-size: 12.5px; color: var(--muted);
      background: var(--panel); border-bottom: 1px solid var(--border); }
    .conv-ic { font-size: 11px; opacity: .7; }
    .conv-name { display: inline-flex; align-items: center; gap: 6px; min-width: 0; max-width: 60%; padding: 1px 6px; margin-left: -6px;
      border: 1px solid transparent; border-radius: 6px; background: transparent; color: var(--text); font-size: 12.5px; }
    button.conv-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: inline-block; }
    .conv-name.auto { color: var(--muted); }
    button.conv-name:hover, button.conv-name:focus-visible { border-color: var(--border); color: var(--heading); }
    .conv-edit { margin-left: 6px; font-size: 11px; opacity: 0; }
    button.conv-name:hover .conv-edit, button.conv-name:focus-visible .conv-edit { opacity: .8; }
    .conv-input { font: inherit; font-size: 12.5px; min-width: 260px; max-width: 60%; flex: 0 1 420px; padding: 1px 6px; margin-left: -6px;
      color: var(--heading); background: var(--bg); border: 1px solid var(--accent); border-radius: 6px; outline: none; }
    .conv-meta { white-space: nowrap; font-variant-numeric: tabular-nums; }
    .conv-err { color: var(--red); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .subbar { display: flex; align-items: center; gap: 12px; padding: 6px 14px; background: var(--panel); border-bottom: 1px solid var(--border); white-space: nowrap; }
    .roots { display: flex; gap: 8px; min-width: 0; flex: 0 1 auto; overflow: hidden; }
    .meter { display: inline-flex; align-items: center; gap: 5px; padding: 1px 9px; font-size: 12px; border-radius: 999px; background: transparent; }
    .ctx .at { color: var(--accent); font-weight: 600; }
    .ctx .muted { color: var(--muted); }
    .ctx .warn { color: var(--yellow); }
    .ctx .re { color: var(--muted); display: inline-block; }
    .ctx:hover:not(:disabled) .re { color: var(--accent); }
    .badge { display: inline-block; min-width: 18px; padding: 0 5px; margin-left: 4px; border-radius: 9px; background: var(--accent); color: var(--accent-ink); font-size: 11px; text-align: center; }
    .root { display: flex; gap: 6px; align-items: center; padding: 2px 10px; border: 1px solid var(--border); border-radius: 999px; background: var(--panel-2); }
    .root { min-width: 0; }
    .branch { color: var(--green); overflow: hidden; text-overflow: ellipsis; max-width: 320px; }
    .dirty { color: var(--yellow); font-size: 12px; }
    .tag { font-size: 11px; color: var(--muted); border: 1px solid var(--border); border-radius: 4px; padding: 0 4px; }
    .spacer { flex: 1; }
    .model { color: var(--muted); font-size: 12px; }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--red); }
    .dot.on { background: var(--green); }
    main { flex: 1; overflow: auto; padding: 16px 18px; display: flex; flex-direction: column; gap: 10px; }
    main.motif { background-image: var(--motif); background-size: 140px 140px; }
    .greet { margin: auto; text-align: center; max-width: 520px; display: flex; flex-direction: column; align-items: center; gap: 6px;
      padding: 18px 22px; border-radius: 12px; background: color-mix(in srgb, var(--bg) 88%, transparent); }
    .greet-emoji { font-size: 30px; }
    .greet-line { margin: 0; font-size: 16px; color: var(--heading); }
    .greet .hint { margin: 0; }
    .reaction { font-size: 13px; font-style: italic; color: var(--accent); padding-left: 2px; }
    .tf { font-size: 12px; padding: 2px 9px; border-radius: 999px; border: 1px solid var(--accent); color: var(--accent);
      font-variant-numeric: tabular-nums; cursor: default; }
    .night { display: flex; gap: 10px; align-items: center; margin: 8px 18px 0; padding: 8px 12px; border-radius: 8px;
      border: 1px solid var(--accent); background: color-mix(in srgb, var(--accent) 10%, var(--panel)); font-size: 13px; }
    .night span { flex: 1; }
    .night button { padding: 0 8px; }
    .pick-backdrop { position: fixed; inset: 0; background: #0009; display: grid; place-items: center; z-index: 30; }
    .pick { width: min(420px, 92vw); display: flex; flex-direction: column; gap: 12px; padding: 16px 18px; border-radius: 12px;
      background: var(--panel); border: 1px solid var(--border); }
    .pick h3 { margin: 0; font-size: 15px; font-weight: 600; overflow-wrap: anywhere; }
    .pick-list { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
    .pick-list button { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; padding: 8px 10px; text-align: left; }
    .pick-list button .muted { font-size: 11.5px; }
    .pick-remember { display: flex; gap: 8px; align-items: center; font-size: 13px; }
    .pick-foot { display: flex; align-items: center; gap: 10px; font-size: 12px; }
    .pick-foot .muted { flex: 1; }
    .open-msg { position: fixed; bottom: 90px; left: 50%; transform: translateX(-50%); z-index: 31; padding: 8px 14px; border-radius: 8px;
      background: var(--panel); border: 1px solid var(--red); color: var(--text); font-size: 13px; max-width: 90vw; }
    .open-note { position: fixed; bottom: 90px; left: 50%; transform: translateX(-50%); z-index: 31; padding: 7px 14px; border-radius: 8px;
      background: var(--panel); border: 1px solid var(--border); border-left: 3px solid var(--accent); color: var(--text); font-size: 13px;
      max-width: 90vw; display: flex; align-items: center; gap: 8px; box-shadow: 0 6px 20px rgb(0 0 0 / .25); }
    .open-note app-icon { color: var(--accent); }
    .wtabs { display: flex; gap: 4px; min-width: 0; overflow-x: auto; scrollbar-width: thin; flex: 0 1 auto; padding: 2px 0; }
    .wtab { display: flex; align-items: center; gap: 6px; padding: 3px 6px 3px 10px; border-radius: 8px; cursor: pointer;
      border: 1px solid var(--border); background: transparent; color: var(--muted); white-space: nowrap; font-size: 13px;
      box-shadow: inset 0 -2px 0 var(--wcolor, transparent); flex: 0 0 auto; max-width: 240px; }
    .wtab:hover { color: var(--text); background: color-mix(in srgb, var(--panel) 60%, transparent); }
    .wtab.on { color: var(--heading); background: var(--panel); border-color: color-mix(in srgb, var(--accent) 55%, var(--border)); }
    .wtab:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    .wtab .clash { color: var(--yellow); font-size: 11px; }
    .clash-bar { display: flex; align-items: center; gap: 10px; padding: 6px 14px; font-size: 13px; color: var(--text);
      background: color-mix(in srgb, var(--yellow) 14%, var(--panel)); border-bottom: 1px solid color-mix(in srgb, var(--yellow) 40%, var(--border)); }
    .clash-bar span { flex: 1; }
    :host.focus .clash-bar { padding-right: 360px; } /* clear of the floating focus-mode buttons */
    .clash-bar button { padding: 2px 10px; font-size: 12.5px; }
    .clash-bar .x { border: none; background: transparent; color: var(--muted); }
    .wtab .th { font-size: 12px; margin: 0 -2px; }
    .wtab .nm { overflow: hidden; text-overflow: ellipsis; }
    .wtab .tm { font-size: 11px; font-variant-numeric: tabular-nums; color: var(--accent); }
    .wtab .st { width: 12px; text-align: center; font-size: 11px; line-height: 1; }
    .wtab .st[data-s="idle"] { color: var(--muted); opacity: .45; }
    .wtab .st[data-s="working"] { color: var(--accent); display: inline-block; animation: spin 1.6s linear infinite; }
    .wtab .st[data-s="needs-you"] { color: var(--yellow); animation: pulse-dot 1.2s ease-in-out infinite; }
    .wtab .st[data-s="done"] { color: var(--green); }
    .wtab .st[data-s="error"], .wtab .st[data-s="disconnected"] { color: var(--red); }
    .wtab[data-state="needs-you"]:not(.on) { border-color: var(--yellow); }
    @keyframes pulse-dot { 50% { opacity: .35; } }
    .wtab .ic { padding: 0 5px; border: none; background: transparent; font-size: 11px; color: var(--muted); line-height: 18px; }
    .wtab .ic:hover:not(:disabled) { color: var(--text); background: var(--border); }
    .wtab .x { visibility: hidden; }
    .wtab:hover .x, .wtab.on .x, .wtab:focus-within .x { visibility: visible; }
    .plus-wrap { position: relative; flex: 0 0 auto; }
    .plus { padding: 2px 9px; font-size: 14px; }
    .plus-menu { position: absolute; top: calc(100% + 6px); left: 0; z-index: 20; min-width: 230px; max-height: 60vh; overflow: auto;
      display: flex; flex-direction: column; gap: 2px; padding: 6px; border-radius: 10px; background: var(--panel); border: 1px solid var(--border); }
    .plus-menu button { text-align: left; border: none; background: transparent; padding: 6px 10px; white-space: nowrap; }
    .plus-menu button:hover { background: var(--border); }
    .plus-menu button.task { padding-left: 22px; font-size: 12.5px; }
    .plus-menu .mem { margin: 6px 4px 0; max-width: 260px; font-size: 12px; line-height: 1.45; color: var(--muted); white-space: normal; }
    .plus-menu hr { border: none; border-top: 1px solid var(--border); margin: 4px 2px; }
    .plus-menu .muted { padding: 6px 10px; font-size: 12.5px; }
    .open-list { display: flex; flex-wrap: wrap; gap: 8px; justify-content: center; }
    .who { align-self: center; font-size: 12px; color: var(--muted); white-space: nowrap; font-variant-numeric: tabular-nums; }
    .hint, .muted { color: var(--muted); }
    .user { color: var(--muted); white-space: pre-wrap; border-left: 2px solid var(--accent); padding-left: 10px; }
    .user .shots { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 6px; }
    .user .shot { padding: 0; border: 1px solid var(--border); border-radius: 6px; overflow: hidden; background: none; cursor: zoom-in; }
    .user .shot img { display: block; max-height: 120px; max-width: 220px; }
    .user .shot.big { cursor: zoom-out; }
    .user .shot.big img { max-height: 70vh; max-width: 100%; }
    .fold { display: flex; align-items: baseline; gap: 6px; width: 100%; text-align: left; padding: 3px 8px; font-size: 12.5px;
      color: var(--muted); background: transparent; border: 1px dashed var(--border); border-radius: 6px; }
    .fold:hover { color: var(--text); border-style: solid; }
    .fold .tri { display: inline-block; transition: transform .15s ease; }
    .fold.open .tri { transform: rotate(90deg); }
    .folded { border-left: 1px dashed var(--border); margin-left: 12px; padding-left: 10px; display: flex; flex-direction: column; gap: 8px; }
    .text { display: grid; grid-template-columns: 18px minmax(0, 1fr); } /* minmax: long code lines scroll instead of overflowing */
    .bullet { color: var(--text); }
    .bullet.emoji { font-size: 13px; }
    .tool { border: 1px solid var(--border); border-radius: 6px; background: var(--panel); }
    .tool.err { border-color: var(--red); }
    .tool-head { padding: 4px 10px; cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; display: flex; gap: 6px; align-items: baseline; }
    .tic { display: inline-flex; color: var(--accent); align-self: center; margin-right: -1px; }
    .permission .tic, .perm .tic { margin: 0 3px 0 4px; vertical-align: -0.1em; }
    .ficons { display: inline-flex; gap: 3px; color: var(--muted); }
    .ficons app-icon { --icon-size: 13px; }
    .tool-head .muted { overflow: hidden; text-overflow: ellipsis; flex: 0 1 auto; min-width: 0; }
    .stats { margin-left: auto; font-size: 12px; }
    .plus { color: var(--green); } .minus { color: var(--red); }
    .tool app-diff-view { display: block; border-top: 1px solid var(--border); }
    .state { display: inline-block; width: 16px; color: var(--green); }
    .tool.err .state { color: var(--red); }
    pre { margin: 0; padding: 8px 10px; border-top: 1px solid var(--border); white-space: pre-wrap; word-break: break-word; max-height: 360px; overflow: auto; font-size: 12px; }
    .result { color: var(--muted); }
    .perm { border: 1px solid var(--yellow); border-radius: 6px; padding: 8px 10px; display: flex; flex-direction: column; gap: 8px; align-items: flex-start; }
    .perm-actions { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
    .perm-actions .allow { border-color: color-mix(in srgb, var(--green) 55%, var(--border)); }
    .perm-actions .always .scope { color: var(--muted); font-size: 11.5px; margin-left: 2px; }
    .plan-src { font-size: 11.5px; margin-top: -2px; }
    .plan.missing { color: var(--muted); font-size: 13px; }
    .plan { width: 100%; padding: 10px 12px; border: 1px solid var(--border); border-radius: 6px; background: var(--bg); max-height: 420px; overflow: auto; }
    .preview { display: block; width: 100%; border: 1px solid var(--border); border-radius: 4px; overflow: hidden; }
    .cmd { width: 100%; margin: 0; padding: 6px 10px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg); color: var(--syn-string); }
    .del { color: var(--red); text-decoration: line-through; }
    .add { color: var(--green); }
    .done { font-size: 12px; }
    .ctxmeter { display: flex; flex-direction: column; gap: 3px; padding-bottom: 4px; white-space: nowrap; font-size: 12px; min-width: 150px; }
    .ctx-top { display: flex; align-items: baseline; gap: 4px; }
    .ctx-label { color: var(--muted); margin-right: 2px; }
    .ctx-num { font-family: var(--mono); font-weight: 600; }
    .ctxmeter .compact { margin-left: auto; padding: 0 7px; font-size: 11.5px; line-height: 18px; }
    .ctx-bar { height: 4px; border-radius: 2px; background: var(--border); overflow: hidden; }
    .ctx-bar span { display: block; height: 100%; background: var(--green); border-radius: 2px; transition: width .4s ease, background-color .4s; }
    .ctxmeter.warn .ctx-bar span { background: var(--yellow); }
    .ctxmeter.over .ctx-bar span { background: var(--red); }
    .ctxmeter.over .ctx-num { color: var(--red); }
    /* Opening an earlier conversation: a card pinned to the top of the conversation; what's drawn so far shows dimly
       behind it. It fades in after a moment, so a quick open doesn't flash. */
    .earlier { display: flex; justify-content: center; margin: 4px 0 14px; }
    .earlier button { display: inline-flex; align-items: center; gap: 6px; font-size: 12.5px; padding: 4px 12px; color: var(--muted); }
    .earlier button:hover { color: var(--text); }
    .opening-wrap { position: sticky; top: 0; height: 0; z-index: 5; display: flex; justify-content: center; align-items: flex-start; }
    .opening-card { margin-top: 18vh; display: flex; gap: 12px; align-items: flex-start; min-width: 300px; max-width: min(520px, 90%);
      padding: 14px 18px; background: var(--panel); border: 1px solid var(--border); border-radius: 10px;
      box-shadow: 0 10px 30px rgb(0 0 0 / .25); opacity: 0; animation: oc-in .2s ease .18s forwards; }
    .oc-ico { color: var(--accent); padding-top: 2px; }
    .oc-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
    .oc-title { color: var(--heading); font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .oc-bar { height: 3px; border-radius: 2px; background: var(--border); overflow: hidden; }
    .oc-bar i { display: block; height: 100%; background: var(--accent); transition: width .15s linear; }
    .oc-bar.reading i { width: 35% !important; animation: oc-slide 1.1s ease-in-out infinite; }
    main.opening > :not(.opening-wrap) { opacity: .2; pointer-events: none; transition: opacity .2s; }
    @keyframes oc-in { to { opacity: 1; } }
    @keyframes oc-slide { from { transform: translateX(-100%); } to { transform: translateX(290%); } }
    @media (prefers-reduced-motion: reduce) {
      .opening-card { animation-duration: 0s; }
      .oc-bar.reading i { animation: none; width: 100% !important; opacity: .5; }
    }
    .conn-bar { display: flex; align-items: center; gap: 10px; padding: 7px 14px; font-size: 13px; color: var(--text);
      background: color-mix(in srgb, var(--red) 14%, var(--panel)); border-bottom: 1px solid color-mix(in srgb, var(--red) 45%, transparent); }
    .conn-bar > app-icon { color: var(--red); flex: none; }
    .conn-bar > span { flex: 1; }
    .conn-bar .muted { display: block; font-size: 12px; margin-top: 2px; }
    .conn-bar button { font-size: 12px; padding: 2px 10px; flex: none; }
    .conn-bar.ok { background: color-mix(in srgb, var(--green) 12%, var(--panel)); border-bottom-color: color-mix(in srgb, var(--green) 40%, transparent); }
    .conn-bar.ok > app-icon { color: var(--green); }
    .queued { display: flex; align-items: center; gap: 10px; width: 100%; padding: 7px 10px; margin-bottom: 6px; border-radius: 8px;
      border: 1px dashed var(--accent); background: color-mix(in srgb, var(--accent) 7%, var(--panel)); font-size: 12.5px; }
    .queued > app-icon { color: var(--accent); }
    .queued .q-body { flex: 1; min-width: 0; }
    .queued .q-head { color: var(--muted); font-size: 11.5px; }
    .queued .q-text { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--text); }
    .queued button { font-size: 12px; padding: 2px 9px; }
    .queued button.x { border: none; background: none; color: var(--muted); padding: 2px 4px; }
    .search-wrap { position: sticky; top: 0; z-index: 6; display: flex; justify-content: flex-end; align-items: flex-start; height: 0; }
    .searchbar { display: flex; align-items: center; gap: 6px; margin-top: 4px; padding: 5px 6px 5px 10px; background: var(--panel);
      border: 1px solid var(--border); border-radius: 8px; box-shadow: 0 6px 20px rgb(0 0 0 / .3); color: var(--muted); }
    .searchbar input { width: 220px; border: none; outline: none; background: none; color: var(--text); font: inherit; font-size: 13px; }
    .searchbar .count { font-size: 12px; min-width: 70px; text-align: right; font-variant-numeric: tabular-nums; }
    .searchbar .ic { border: none; background: none; padding: 2px 4px; color: var(--muted); }
    .searchbar .ic:hover:not(:disabled) { color: var(--text); }
    .entry.hit { outline: 1px solid color-mix(in srgb, var(--accent) 60%, transparent); outline-offset: 4px; border-radius: 6px; }
    ::highlight(rin-find) { background: color-mix(in srgb, var(--yellow) 35%, transparent); color: inherit; }
    ::highlight(rin-find-current) { background: var(--accent); color: var(--bg); }
    .impact-note { display: flex; gap: 9px; font-size: 12.5px; padding: 8px 11px; border: 1px solid var(--border); border-left: 3px solid var(--yellow);
      border-radius: 6px; background: var(--panel); max-width: 760px; }
    .impact-note .ico { color: var(--yellow); padding-top: 1px; }
    .impact-note ul { margin: 4px 0; padding-left: 18px; }
    .impact-note li { margin: 2px 0; }
    .impact-note li .muted { margin-left: 6px; }
    .impact-note .mono { font-family: var(--mono); color: var(--heading); }
    .compact-line { font-size: 12.5px; color: var(--fg); display: flex; gap: 6px; align-items: baseline; flex-wrap: wrap; }
    .compact-line .ico { color: var(--accent); display: inline-block; }
    .compact-line .ico.spin { animation: spin 1.6s linear infinite; }
    .compact-line.failed { color: var(--red); }
    @keyframes spin { to { transform: rotate(360deg); } }
    .kbd-hint { font-size: 11.5px; color: var(--muted); margin-left: auto; }
    .kbd-hint kbd { margin-left: 2px; }
    kbd { font-family: var(--mono); font-size: 10.5px; padding: 0 4px; margin-left: 4px; border: 1px solid var(--border);
      border-bottom-width: 2px; border-radius: 4px; color: var(--muted); background: var(--bg); }
    .tool-head .open { margin-left: 8px; padding: 0 8px; font-size: 11.5px; line-height: 18px; align-self: center; }
    .tool-head .open.push { margin-left: auto; }
    .turn { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 12.5px; }
    .turn .chip { display: inline-flex; gap: 4px; align-items: baseline; padding: 0 8px; border-radius: 999px; font-size: 12px; line-height: 20px;
      border: 1px solid var(--border); background: var(--panel); font-family: var(--mono); }
    .turn .chip.off { color: var(--muted); }
    .turn .chip .mark { color: var(--yellow); }
    .turn .chip[data-s="added"] .mark { color: var(--green); }
    .turn .chip[data-s="deleted"] .mark { color: var(--red); }
    .turn .chip.undone { text-decoration: line-through; text-decoration-color: color-mix(in srgb, var(--muted) 60%, transparent); }
    .turn .undo { margin-left: 4px; padding: 1px 10px; font-size: 12px; }
    .undo-result { flex-basis: 100%; color: var(--muted); font-size: 12px; }
    .undo-result .warn { color: var(--yellow); }
    .undo-result .err { color: var(--red); }
    .error { color: var(--red); white-space: pre-wrap; }
    .working { color: var(--muted); }
    .working .spin { color: var(--accent); margin-right: 4px; }
    .working .secs { margin-left: 6px; font-size: 12px; opacity: .8; font-variant-numeric: tabular-nums; }
    /* A soft light sweeps across the words (tinted with the theme's accent); a new phrase slides up into place. */
    .working .phrase {
      display: inline-block; margin-left: 2px;
      background: linear-gradient(90deg, var(--muted) 0%, var(--muted) 38%,
        color-mix(in srgb, var(--accent) 55%, var(--heading)) 50%, var(--muted) 62%, var(--muted) 100%);
      background-size: 260% 100%; -webkit-background-clip: text; background-clip: text; color: transparent;
      animation: phrase-shimmer 2.4s linear infinite, phrase-in .38s cubic-bezier(.2,.8,.3,1);
    }
    @keyframes phrase-shimmer { from { background-position: 100% 0; } to { background-position: 0 0; } }
    @keyframes phrase-in { from { opacity: 0; transform: translateY(6px); filter: blur(2px); } to { opacity: 1; transform: none; filter: none; } }
    .entry { min-width: 0; border-radius: 6px; }
    .entry.attention { --glow: var(--yellow); }
    .entry.attention:has(app-question-card) { --glow: var(--accent); }
    footer { position: relative; display: flex; gap: 10px; align-items: flex-end; padding: 14px 14px 10px; border-top: 1px solid var(--border); background: var(--panel); }
    footer.colored { border-top: 2px solid var(--ws); }
    .target { position: absolute; top: -11px; left: 14px; padding: 0 9px; font-size: 11.5px; line-height: 20px; color: var(--muted);
      background: var(--panel); border: 1px solid var(--ws); border-radius: 10px; white-space: nowrap; max-width: 60%; overflow: hidden; text-overflow: ellipsis; }
    .target b { color: var(--heading); font-weight: 600; }
    footer.colored .target b { color: var(--ws); }
    .stripe { height: 4px; flex: none; }
    footer app-mention-input { flex: 1; }
  `],
  host: {
    '(document:keydown.escape)': 'onEscape()',
    '(document:keydown)': 'onKey($event)',
    '(document:keydown.control.shift.f)': 'toggleFocus($event)',
    '(document:click)': 'plusOpen.set(false)',
    '[class.docked]': "!!panel() && theme.dock() === 'dock'",
    '[class.focus]': 'theme.focus()',
    '[style.--dock-w.px]': 'theme.dockWidth()',
  },
})
export class AppComponent {
  agent = inject(AgentService);
  theme = inject(ThemeService); // applies the saved theme on startup
  opener = inject(OpenerService);
  editors = EDITORS;
  isFound = (id: string) => !!(this.opener.found() as Record<string, boolean> | null)?.[id];
  /** The logo's gradient: each member's accent colour, in Nightcord order. */
  readonly logoGradient = `linear-gradient(90deg, ${(['kanade', 'mafuyu', 'ena', 'mizuki'] as const)
    .map((id) => (this.theme.byId(id) ?? THEMES[0]).colors.accent).join(', ')})`;
  /** "D:\\work\\app\\x.ts" → "x.ts" */
  baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;
  workspaces = signal<Workspace[]>([]);
  /** The active tab's workspace ('' when no tab is open). */
  workspaceId = computed(() => this.agent.active()?.workspaceId ?? '');
  plusOpen = signal(false);
  dragTab?: WorkspaceSession;
  wsOf = (id: string) => this.workspaces().find((w) => w.id === id);
  /** A workspace's own theme, for its tab (none when it follows the theme menu). */
  themeOf = (id: string) => { const t = this.agent.workspaceThemes()[id]; return t ? this.theme.themes.find((x) => x.id === t) : undefined; };
  tabName = (id: string) => { const w = this.wsOf(id); return w ? (w.task ? w.task.name : w.name) : 'Workspace'; };
  colorVar = (c: string) => COLOR_HEX[c as ColorName] ?? 'var(--accent)';
  /** Workspaces without a tab, for the ＋ menu (each main workspace followed by its tasks). */
  closedWorkspaces = computed(() => this.ordered().filter((w) => !this.agent.tabs().some((t) => t.workspaceId === w.id)));
  stateMark = (s: SessionState) => ({ idle: '●', working: '✻', 'needs-you': '!', done: '✓', error: '✗', disconnected: '⚠' })[s];
  private stateWords: Record<SessionState, string> = {
    idle: 'Idle', working: 'Claude is working', 'needs-you': 'Needs you: approve a change or answer a question', done: 'Finished while you were away',
    error: 'Stopped with an error while you were away', disconnected: 'Disconnected from RinAgent',
  };
  tabTitle(s: WorkspaceSession, i: number) {
    return `${this.tabName(s.workspaceId)}: ${this.stateWords[s.state()]}${i < 9 ? ` (Alt+${i + 1})` : ''}`;
  }
  /** Seconds tick for the tabs' timers, only while something is working. */
  private secTick = signal(Date.now());
  elapsedOf(s: WorkspaceSession) {
    const secs = Math.max(0, Math.floor((this.secTick() - s.busySince()) / 1000));
    return secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
  }
  /** Repo folders the open tabs share, per workspace. */
  clashes = computed(() => findClashes(this.agent.tabs().map((t) => this.wsOf(t.workspaceId)).filter((w): w is Workspace => !!w)));
  /** Dismissed warnings, by the set of tabs that clashed (a new clash shows again). */
  private dismissed = signal(new Set<string>());
  private clashKey = (id: string, cl: Clash[]) => id + '>' + cl.map((c) => c.otherId + ':' + c.path).sort().join(',');
  activeClashes = computed(() => {
    const id = this.workspaceId(), cl = this.clashes()[id] ?? [];
    return cl.length && !this.dismissed().has(this.clashKey(id, cl)) ? cl : [];
  });
  dismissClash() {
    const id = this.workspaceId();
    this.dismissed.update((s) => new Set(s).add(this.clashKey(id, this.clashes()[id] ?? [])));
  }
  clashText(cl: Clash[]) {
    const byOther = new Map<string, string[]>();
    for (const c of cl) byOther.set(c.otherName, [...(byOther.get(c.otherName) ?? []), c.folder]);
    return [...byOther].map(([name, folders]) => `${name} is also open on ${folders.join(' and ')}.`).join(' ');
  }
  /** Before sending: if a tab sharing a repo with this one is busy, ask first. */
  checkClash = (doing: 'send' | 'commit' = 'send') => {
    const busy = (this.clashes()[this.workspaceId()] ?? []).filter((c) => this.agent.tabs().some((t) => t.workspaceId === c.otherId && t.busy()));
    if (!busy.length) return true;
    const names = [...new Set(busy.map((c) => c.otherName))].join(' and ');
    const folders = [...new Set(busy.map((c) => c.folder))].join(' and ');
    return doing === 'send'
      ? confirm(`Claude is working in ${names} right now, in the same ${folders} folder. Both could change the same files.\n\nSend anyway?`)
      : confirm(`Claude is working in ${names} right now, in the same ${folders} folder, and could change files while you commit.\n\nCommit anyway?`);
  };

  checkSend = () => this.checkClash('send');

  // ---- Ctrl+F: search this conversation (all of it: folded steps and earlier steps too) ----
  searchOpen = signal(false);
  searchQ = signal('');
  searchPos = signal(0);
  /** The entry the current match is in (its index), outlined. */
  searchHit = signal<number | null>(null);
  @ViewChild('findBox') private findBox?: ElementRef<HTMLInputElement>;
  private searchTimer?: ReturnType<typeof setTimeout>;
  /** Each entry's position in the conversation (for jumping to it). */
  entryIndex = computed(() => new Map(this.agent.entries().map((e, i) => [e, i] as const)));
  /** Indexes of the entries matching the search, oldest first. */
  searchMatches = computed(() => {
    const q = this.searchQ().trim().toLowerCase();
    if (!q) return [] as number[];
    const out: number[] = [];
    this.agent.entries().forEach((e, i) => { if (entryText(e).toLowerCase().includes(q)) out.push(i); });
    return out;
  });
  openSearch() {
    this.searchOpen.set(true);
    setTimeout(() => { this.findBox?.nativeElement.focus(); this.findBox?.nativeElement.select(); });
  }
  closeSearch() {
    this.searchOpen.set(false);
    this.searchHit.set(null);
    clearHighlights();
  }
  setSearch(q: string) {
    this.searchQ.set(q);
    clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => {
      const m = this.searchMatches();
      this.searchPos.set(Math.max(0, m.length - 1)); // the newest match first
      this.goToMatch();
    }, 150);
  }
  searchKey(ev: KeyboardEvent) {
    if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); this.closeSearch(); return; }
    if (ev.key === 'Enter') { ev.preventDefault(); this.stepSearch(ev.shiftKey ? 1 : -1); } // Enter: older, like reading back
  }
  stepSearch(d: number) {
    const n = this.searchMatches().length;
    if (!n) return;
    this.searchPos.set((this.searchPos() + d + n) % n);
    this.goToMatch();
  }
  /** Shows the current match: unfolds its steps or shows earlier steps if needed, scrolls to it, highlights the words. */
  private goToMatch() {
    const i = this.searchMatches()[this.searchPos()];
    if (i === undefined) { this.searchHit.set(null); this.highlight(); return; }
    const entry = this.agent.entries()[i];
    const view = this.view();
    const at = view.findIndex((v) => v.entry === entry || v.group?.entries.includes(entry));
    if (at >= 0) {
      const item = view[at];
      if (item.group && !this.expanded().has(item.key)) this.expanded.update((s) => new Set(s).add(item.key));
      const hidden = view.length - this.showLimit();
      if (at < hidden) { this.keepScroll = true; this.showLimit.set(view.length - at + 5); }
    }
    this.searchHit.set(i);
    setTimeout(() => {
      const el = this.scroller?.nativeElement.querySelector(`[data-i="${i}"]`);
      el?.scrollIntoView({ block: 'center' });
      this.highlight();
      this.keepScroll = false;
    }, 60);
  }
  /** Marks every occurrence on screen (CSS highlights: no change to the page's text). */
  private highlight() {
    clearHighlights();
    const q = this.searchQ().trim().toLowerCase(), root = this.scroller?.nativeElement;
    const H = (window as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
    const reg = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
    if (!q || !root || !H || !reg) return;
    const ranges: Range[] = [], current: Range[] = [];
    const hit = this.searchHit();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if ((n.parentElement?.closest('.search-wrap, .opening-wrap'))) continue;
      const text = (n.textContent ?? '').toLowerCase();
      for (let k = text.indexOf(q); k >= 0; k = text.indexOf(q, k + q.length)) {
        const r = document.createRange();
        r.setStart(n, k); r.setEnd(n, k + q.length);
        (hit !== null && n.parentElement?.closest(`[data-i="${hit}"]`) ? current : ranges).push(r);
        if (ranges.length + current.length > 2000) break;
      }
    }
    reg.set('rin-find', new H(...ranges));
    reg.set('rin-find-current', new H(...current));
  }

  // ---- lost connection: a countdown to the next try ----
  private connTick = signal(Date.now());
  reconnectSecs(at: number) { return Math.max(0, Math.ceil((at - this.connTick()) / 1000)); }

  /** The character editor: a character's id, or null for a new one. */
  characterEdit = signal<{ id: string | null } | null>(null);

  // ---- Ctrl+K: one box to go anywhere or do anything ----
  cmdOpen = signal(false);
  private cmdSessions = signal<SessionSummary[]>([]);
  findFiles = (q: string) => this.agent.searchFiles(q);
  /** Letters typed right after Ctrl+K, before the box is on screen. */
  private cmdSeed = '';
  takeSeed = () => { const s = this.cmdSeed; this.cmdSeed = ''; return s; };
  openCommands() {
    this.cmdSeed = '';
    this.cmdOpen.set(true);
    if (this.workspaceId()) this.agent.sessions().subscribe({ next: (s) => this.cmdSessions.set(s), error: () => this.cmdSessions.set([]) });
  }
  /** Esc: closes the Ctrl+K box or the search first; otherwise stops Claude, as before. */
  onEscape() {
    if (this.cmdOpen() || this.searchOpen()) return; // they close themselves
    if (this.agent.busy()) this.agent.interrupt();
  }
  commands = computed<Command[]>(() => {
    const out: Command[] = [];
    const ws = this.workspaceId(), busy = this.agent.busy();
    this.agent.tabs().forEach((s, i) => {
      if (s === this.agent.active()) return;
      out.push({ id: 'tab:' + s.workspaceId, group: 'Open tabs', label: this.tabName(s.workspaceId), icon: 'folder',
        detail: ({ working: 'working', 'needs-you': 'needs you', done: 'done', error: 'error', disconnected: 'disconnected', idle: '' } as Record<string, string>)[s.state()],
        key: i < 9 ? `Alt+${i + 1}` : undefined, run: () => this.agent.activate(s) });
    });
    const open = new Set(this.agent.tabs().map((s) => s.workspaceId));
    for (const w of this.ordered()) if (!open.has(w.id)) {
      out.push({ id: 'ws:' + w.id, group: 'Workspaces', label: w.task ? w.task.name : w.name, detail: w.task ? 'task' : '', icon: w.task ? 'git-branch' : 'folder', run: () => this.open(w.id) });
    }
    if (ws && !busy) for (const s of this.cmdSessions().slice(0, 30)) {
      if (s.sessionId === this.agent.sessionId()) continue;
      out.push({ id: 'conv:' + s.sessionId, group: 'Conversations', label: s.title || 'Untitled conversation', detail: ago(s.lastModified, Date.now()),
        icon: 'history', keywords: 'conversation history resume', run: () => this.resume(s) });
    }
    const act = (id: string, label: string, icon: IconName, run: () => void, extra: Partial<Command> = {}) =>
      out.push({ id: 'act:' + id, group: 'Actions', label, icon, run, ...extra });
    if (ws) {
      act('changes', 'Changes: review and commit', 'git-compare', () => this.panel.set('changes'), { keywords: 'diff uncommitted commit' });
      act('find', 'Search this conversation', 'search', () => this.openSearch(), { key: 'Ctrl+F', keywords: 'find' });
      if (!busy) act('history', 'History: open an earlier conversation', 'history', () => this.panel.set('history'));
      if (!busy) act('new', 'New session', 'message-square-plus', () => this.agent.newSession(), { keywords: 'fresh conversation clear' });
      if (busy) act('stop', 'Stop Claude', 'x', () => this.agent.interrupt(), { key: 'Esc' });
      if (!busy && this.agent.entries().length) act('compact', 'Compact the conversation', 'rows-3', () => this.agent.compact(), { keywords: 'summary context smaller' });
      if (this.wsOf(ws)?.codeMap) act('map', 'Code map', 'map', () => this.panel.set('codemap'), { keywords: 'graphify impact' });
      act('files', 'Refresh the @ file list', 'refresh-cw', () => this.agent.refreshFiles().subscribe(), { keywords: 'mention index' });
      act('edit', 'Edit this workspace', 'pencil', () => this.editing.set(ws), { keywords: 'folders repos settings' });
      act('task', 'New task (its own branch)', 'git-branch-plus', () => this.creatingTask.set(true), { keywords: 'branch worktree ticket' });
    }
    act('newws', 'New workspace…', 'plus', () => this.editing.set(''));
    act('focus', this.theme.focus() ? 'Leave focus mode' : 'Focus mode', 'panel-right', () => this.theme.focus.set(!this.theme.focus()), { key: 'Ctrl+Shift+F' });
    act('newchar', 'New character (theme and voice)…', 'plus', () => this.characterEdit.set({ id: null }), { keywords: 'theme voice persona custom create' });
    act('settings', 'Settings', 'settings', () => this.panel.set('settings'), { keywords: 'preferences options notifications sound editor voice' });
    act('perf', 'Performance report', 'zap', () => this.panel.set('perf'), { keywords: 'speed slow timing log benchmark compare console' });
    act('help', 'Help', 'circle-help', () => this.panel.set('help'), { keywords: 'guide how' });
    const own = ws ? this.agent.workspaceThemes()[ws] : undefined;
    for (const t of this.theme.all()) if (t.id !== this.theme.id()) {
      out.push({ id: 'theme:' + t.id, group: 'Theme', label: `${t.emoji} ${t.name}`, icon: 'palette', keywords: 'theme colour color',
        run: () => (ws && own ? this.agent.setWorkspaceTheme(ws, t.id) : this.theme.set(t.id)) });
    }
    return out;
  });
  /** Enter in the message box: straight to Claude, or queued while Claude is working. */
  send(msg: { text: string; images?: PromptImage[] }) {
    if (this.agent.busy() || this.agent.queued()) this.agent.queue(msg);
    else this.agent.prompt(msg);
  }
  // ---- drafts: what you've typed (and pasted) belongs to its tab, and survives a reload or crash ----
  private draftWs = '';
  private draftTimer?: ReturnType<typeof setTimeout>;
  private draftKey = (ws: string) => `rinagent.draft.${ws}`;
  draftChanged() { clearTimeout(this.draftTimer); this.draftTimer = setTimeout(() => this.saveDraft(this.draftWs), 300); }
  private saveDraft(ws: string) {
    if (!ws || !this.composer) return;
    clearTimeout(this.draftTimer);
    const d = this.composer.draft();
    try {
      if (!d.text.trim() && !d.images.length) { localStorage.removeItem(this.draftKey(ws)); return; }
      let json = JSON.stringify(d);
      // pictures can be big: keep the text if they don't fit
      if (json.length > 2_500_000) json = JSON.stringify({ text: d.text, images: [] });
      localStorage.setItem(this.draftKey(ws), json);
    } catch { /* storage full or unavailable: the draft just isn't kept */ }
  }
  private loadDraft(ws: string) {
    let d: { text: string; images?: PromptImage[] } | null = null;
    try { const raw = ws ? localStorage.getItem(this.draftKey(ws)) : null; d = raw ? JSON.parse(raw) : null; } catch { d = null; }
    this.composer?.setDraft(d);
  }

  /** Queued message back into the box to edit (it's no longer queued). */
  editQueued() {
    const q = this.agent.queued();
    if (!q) return;
    this.agent.clearQueued();
    this.composer?.prefill(q.text);
    if (q.images?.length) this.composer?.restoreImages(q.images);
  }

  // ---- the open conversation's name ----
  renaming = signal(false);
  renameError = signal('');
  @ViewChild('nameBox') private nameBox?: ElementRef<HTMLInputElement>;
  private cdr = inject(ChangeDetectorRef);
  startRename() {
    this.renameError.set('');
    this.renaming.set(true);
    this.cdr.detectChanges(); // draw the box now, so typing straight away lands in it
    this.nameBox?.nativeElement.focus();
    this.nameBox?.nativeElement.select();
  }
  saveName(value: string) {
    if (!this.renaming()) return; // Enter already saved; this is the blur that follows
    this.renaming.set(false);
    const name = value.replace(/\s+/g, ' ').trim();
    if (!name || name === this.agent.sessionTitle()) return;
    this.agent.renameSession(name).catch((e: Error) => {
      this.renameError.set(e.message);
      setTimeout(() => this.renameError.set(''), 5000);
    });
  }
  /** "$0.4213 so far · 12 messages" for the conversation strip. */
  convStats = computed(() => {
    const list = this.agent.entries();
    const msgs = list.filter((e) => e.kind === 'user').length;
    let cost: number | undefined;
    for (let i = list.length - 1; i >= 0; i--) { const e = list[i]; if (e.kind === 'done' && e.sessionCostUsd) { cost = e.sessionCostUsd; break; } }
    const parts = [];
    if (cost) parts.push(`$${cost.toFixed(cost < 1 ? 4 : 2)} so far`);
    if (msgs) parts.push(`${msgs} message${msgs === 1 ? '' : 's'}`);
    return parts.join(' · ');
  });

  closeTab(s: WorkspaceSession) {
    if (s.busy() && !confirm(`Claude is still working in ${this.tabName(s.workspaceId)}. Close the tab and stop it?`)) return;
    this.agent.closeTab(s);
  }
  dropTab(to: number) { if (this.dragTab) this.agent.moveTab(this.dragTab, to); this.dragTab = undefined; }
  /** One-line tool summary with paths shortened to alias:relative, e.g. be:Controllers/MemberController.cs */
  summary = (name: string, input: any) => {
    let text = toolSummary(name, input);
    for (const r of this.agent.roots()) {
      const root = r.path.replace(/[\\/]+$/, '');
      if (text.toLowerCase().startsWith(root.toLowerCase()) && /[\\/]/.test(text.charAt(root.length))) {
        return `${r.alias}:${text.slice(root.length + 1).replace(/\\/g, '/')}`;
      }
    }
    return text;
  };
  @ViewChild('scroller') scroller?: ElementRef<HTMLElement>;

  /** null = editor closed, '' = new workspace, otherwise the id being edited */
  editing = signal<string | null>(null);
  creatingTask = signal(false);
  modeName = (m: string) => MODE_NAMES[m] ?? m;
  toolIcon = toolIcon;
  /** The footer's mode, as an icon: ask first, accept edits, plan, Claude decides. */
  modeIcon = computed<IconName>(() => {
    if (this.autoOn()) return 'zap';
    return ({ acceptEdits: 'file-pen-line', plan: 'map', auto: 'zap' } as Record<string, IconName>)[this.agent.mode()] ?? 'shield';
  });
  /** Up to three different tool icons for a folded group of steps. */
  foldIcons(g: FoldGroup): IconName[] {
    const names = g.entries.map((e) => (e.kind === 'tool' ? e.name : e.kind === 'permission' ? e.toolName : '')).filter(Boolean);
    return [...new Set(names.map(toolIcon))].slice(0, 3);
  }
  autoOn = computed(() => this.agent.mode() === 'auto');
  modeTooltip = computed(() =>
    `Auto mode: Claude decides whether each action is safe and only asks you when it's unsure.\n` +
    `You can switch it on or off at any time, also while Claude is working.\n` +
    `Off: back to this workspace's setting (${MODE_NAMES[this.baseMode()] ?? this.baseMode()}).\nNow: ${MODE_NAMES[this.agent.mode()] ?? this.agent.mode()}`);
  /** The workspace's own Approvals setting, used when Auto is switched off ('Ask first' if the workspace itself is set to Auto). */
  baseMode = computed<PermissionMode>(() => {
    const m = this.current()?.permissionMode;
    return m && m !== 'auto' ? m : 'default';
  });
  toggleAuto() {
    this.agent.setMode(this.autoOn() ? this.baseMode() : 'auto');
  }
  agoText = (ms: number) => ago(ms, this.agent.now());
  /** A folder couldn't be listed (e.g. not a git repo). */
  filesProblem = computed(() => this.agent.fileStatus()?.roots.some((r) => r.error) ?? false);
  filesTooltip = computed(() => {
    const s = this.agent.fileStatus();
    if (!s) return '';
    const lines = s.roots.map((r) => `${r.label} (${r.alias}): ${r.error ?? r.count.toLocaleString() + (r.count === 1 ? ' file' : ' files')}`);
    const when = s.builtAt ? `Updated ${ago(s.builtAt, this.agent.now())} (took ${s.buildMs} ms).` : 'Listing files…';
    return `Files you can mention with @\n${lines.join('\n')}\n${when}\nClick to refresh: picks up files created outside RinAgent.`;
  });
  isDesktop = !!desktop;
  emoji = COLOR_EMOJI;
  /** Stripe colour of the open workspace/task (none if it has no colour). */
  wsColor = computed(() => { const c = this.current()?.color; return c ? COLOR_HEX[c] : ''; });
  serverProblem = signal('');
  panel = signal<'changes' | 'history' | 'help' | 'codemap' | 'settings' | 'perf' | null>(null);
  codemap = inject(CodeMapService);
  /** RinAgent's own map view ("Draw around it"), open over the window. */
  mapView = signal<{ q: string; depth: number } | null>(null);
  @ViewChild('input') private composer?: MentionInputComponent;
  /** "Ask Claude" in the map view: close it and put the question in the message box. */
  noteRepos(n: CommitNote) { return [...new Set(n.items.flatMap((i) => i.repos))].join(' and '); }
  noteKind(k: ImpactKind) { return ({ removed: 'removed or renamed', signature: 'signature changed', type: 'declaration or fields changed', body: 'changed' })[k]; }
  noteStatus(n: CommitNote) {
    return n.others.map((o) => o.changed
      ? `${o.label} has uncommitted changes in ${o.changed} of the ${o.total} file${o.total === 1 ? '' : 's'} that use these.`
      : `${o.label} has no changes in the ${o.total} file${o.total === 1 ? '' : 's'} that use these.`).join(' ');
  }
  /** "Ask Claude to check these" in the Changes panel: into the message box, panel closed unless docked. */
  askFromChanges(text: string) {
    if (this.theme.dock() !== 'dock') this.panel.set(null);
    setTimeout(() => this.composer?.prefill(text));
  }
  askFromMap(text: string) {
    this.mapView.set(null);
    setTimeout(() => this.composer?.prefill(text));
  }
  /** The active workspace's code map, for the chip under the tabs (null: map turned off). */
  mapChip = computed(() => {
    const id = this.workspaceId();
    if (!id || !this.wsOf(id)?.codeMap) return null;
    const build = this.codemap.builds()[id];
    const st = this.codemap.status()[id];
    if (build && !build.error) return { kind: 'building' as const, text: build.files ? `Mapping ${build.files.toLocaleString()} files…` : 'Mapping…' };
    if (build?.error) return { kind: 'error' as const, text: 'Map failed' };
    if (!st) return { kind: 'loading' as const, text: 'Map' };
    if (!st.exists || !st.meta) return { kind: 'empty' as const, text: 'Map: not built' };
    return { kind: st.changedSince?.length ? ('stale' as const) : ('ok' as const), text: `Map · ${when(Date.parse(st.meta.builtAt) / 1000)}`, changed: st.changedSince ?? [] };
  });
  mapChipTitle() {
    const c = this.mapChip();
    if (!c) return '';
    if (c.kind === 'stale') return `Code map: ${c.changed!.join(' and ')} changed since it was built. Click to update it.`;
    if (c.kind === 'empty') return 'Code map: turned on, not built yet. Click to build it.';
    if (c.kind === 'building') return 'Code map: building. Click to see progress.';
    if (c.kind === 'error') return 'Code map: the last build failed. Click for details.';
    return 'Code map: Claude looks things up in it before searching files. Click to update it.';
  }
  dirtyCount = computed(() => this.agent.roots().reduce((n, r) => n + (r.dirty || 0), 0));
  isOpen = isOpen;

  /** File a tool works on, as a full path (Claude Code passes absolute paths). */
  fileOf(input: any): string | undefined {
    const f = input?.file_path ?? input?.notebook_path;
    return typeof f === 'string' && f ? f : undefined;
  }
  openTool(e: Extract<Entry, { kind: 'tool' }>) {
    const file = this.fileOf(e.input);
    if (file) this.opener.open(file, firstChangedLine(e.diff?.patch ?? this.proposed(e.input) ?? undefined));
  }
  nameOf = (p: string) => p.split('/').pop() ?? p;
  mark = (s: TurnFile['status']) => (s === 'added' ? '+' : s === 'deleted' ? '−' : '~');
  names = (fs: TurnFile[]) => fs.map((f) => this.nameOf(f.path)).join(', ');
  failedText = (fs: (TurnFile & { error: string })[]) => fs.map((f) => `${this.nameOf(f.path)} (${f.error})`).join(', ');
  imgUrl = (i: PromptImage) => imageUrl(i);
  toggleFocus(ev: Event) { ev.preventDefault(); this.theme.focus.update((f) => !f); }
  /** The picture in the conversation shown full size (its data), or '' for none. */
  bigShot = signal('');

  /**
   * What the conversation shows: each run of two or more finished tool steps (plus their answered approval cards)
   * is folded into one line, e.g. "Edited 3 files, ran 2 commands". Steps still running, approvals waiting for you,
   * plans and questions always stay visible.
   */
  view = computed(() => {
    const list = this.agent.entries();
    const busy = this.agent.busy();
    const out: { key: string; entry?: Entry; group?: FoldGroup }[] = [];
    const isStep = (e: Entry) => e.kind === 'tool' || (e.kind === 'permission' && !!e.answered && e.toolName !== 'ExitPlanMode');
    for (let i = 0; i < list.length; ) {
      if (!isStep(list[i])) { out.push({ key: 'e' + i, entry: list[i] }); i++; continue; }
      let j = i;
      while (j < list.length && isStep(list[j])) j++;
      const run = list.slice(i, j);
      const tools = run.filter((e): e is Extract<Entry, { kind: 'tool' }> => e.kind === 'tool');
      const live = busy && j === list.length; // the steps Claude is doing right now
      if (tools.length >= 2 && !live && tools.every((t) => t.result !== undefined)) {
        out.push({ key: 'g' + tools[0].id, group: { entries: run, ...summarizeSteps(tools) } });
      } else run.forEach((e, k) => out.push({ key: 'e' + (i + k), entry: e }));
      i = j;
    }
    return out;
  });
  /**
   * Long conversations show only their latest part (newest SHOW_STEP items, more on request), so the page stays
   * quick both while one opens and afterwards. Resets when another conversation is shown.
   */
  private readonly SHOW_STEP = 250;
  private showLimit = signal(this.SHOW_STEP);
  private shownFor = '';
  shown = computed(() => { const v = this.view(); return v.length > this.showLimit() ? v.slice(v.length - this.showLimit()) : v; });
  hiddenEarlier = computed(() => Math.max(0, this.view().length - this.showLimit()));
  earlierStep(n: number) { return Math.min(n, this.SHOW_STEP).toLocaleString(); }
  showEarlier() {
    const el = this.scroller?.nativeElement, before = el ? el.scrollHeight - el.scrollTop : 0;
    this.keepScroll = true;
    this.showLimit.update((n) => n + this.SHOW_STEP);
    // keep what you were looking at in place (the new steps appear above it)
    setTimeout(() => { if (el) el.scrollTop = el.scrollHeight - before; this.keepScroll = false; });
  }
  private keepScroll = false;
  expanded = signal(new Set<string>());
  toggleFold(key: string) {
    this.expanded.update((s) => { const n = new Set(s); n.has(key) ? n.delete(key) : n.add(key); return n; });
  }

  /** 42_310 → "42k", 1_000_000 → "1M". */
  tokens(n: number | undefined) {
    if (n === undefined) return '?';
    if (n >= 1_000_000) return `${+(n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0)}M`;
    if (n >= 1000) return `${Math.round(n / 1000)}k`;
    return String(n);
  }

  /**
   * The context meter: how big the conversation is, measured against the point where it gets compacted
   * (RinAgent's auto-compact setting, or Claude Code's own near-full point when that's off).
   */
  ctx = computed(() => {
    const c = this.agent.context();
    if (!c || c.used === undefined) return null;
    const used = c.used;
    const mine = c.autoCompactAt > 0;
    const limit = (mine ? c.autoCompactAt : c.claudeAutoAt ?? c.max) || 200_000;
    const ratio = used / limit;
    const n = (x: number) => x.toLocaleString();
    const title =
      `This conversation is ${n(used)} tokens${c.max ? ` (the model allows ${n(c.max)})` : ''}. Claude Code sends all of it with every message, ` +
      `so the bigger it gets, the more each message costs, even a short one.\n` +
      (mine
        ? `Auto-compact: after a reply that takes it past ${n(c.autoCompactAt)} tokens, RinAgent compacts it (change this in the theme menu).`
        : `RinAgent's auto-compact is off. Claude Code compacts on its own${c.claudeAutoAt ? ` at about ${n(c.claudeAutoAt)} tokens` : ' when it is nearly full'}.`) +
      `\nCompact now: Claude writes a summary and the conversation continues from it.`;
    return { used, limit, pct: Math.min(100, Math.round(ratio * 100)), level: ratio >= 1 ? 'over' : ratio >= 0.75 ? 'warn' : 'ok', title };
  });

  /** Tooltip for the cost on a Done line: what the numbers are, and the turn's tokens. */
  costTitle(e: Extract<Entry, { kind: 'done' }>) {
    const n = (x: number) => x.toLocaleString();
    const t = e.tokens;
    return 'Claude Code\'s estimate at API prices, not a bill (on a Pro/Max plan it counts toward your usage limits instead).' +
      (t ? `\nThis reply: ${n(t.input)} input, ${n(t.cacheWrite)} written to cache, ${n(t.cacheRead)} read from cache, ${n(t.output)} output tokens.` +
        (t.cacheWrite > t.cacheRead ? '\nMostly cache writes: normal for the first message in a session, or after 5+ minutes idle.' : '') : '') +
      (e.costUsd === undefined ? '\nThis reply\'s own cost isn\'t known: the conversation was resumed, and the total includes earlier replies.' : '');
  }

  /** Whether a file a turn touched is on disk now (so it can be opened). */
  /** This file's change from the turn is currently undone (files skipped by Undo keep Claude's version). */
  isUndone = (e: Extract<Entry, { kind: 'turn' }>, f: TurnFile) =>
    !!e.undone && !!e.result?.restored.some((r) => r.alias === f.alias && r.path === f.path);
  existsNow = (f: TurnFile, undone?: boolean) => (undone ? f.status !== 'added' : f.status !== 'deleted');
  openTurnFile(f: TurnFile) {
    const root = this.agent.roots().find((r) => r.alias === f.alias);
    if (root) this.opener.open(joinPath(root.path, f.path));
  }

  /**
   * Approval cards from the keyboard: A = allow, Shift+A = the first "always allow" choice, D = deny
   * (on a plan: A = approve, D = keep planning); inside a text field (the message box stays usable while Claude
   * works) Alt+Y / Alt+Shift+Y / Alt+N instead. They're ignored while a panel or dialog is open,
   * and for a moment after a card appears, so a key pressed just then doesn't answer it by accident.
   */
  onKey(ev: KeyboardEvent) {
    // Typed right after Ctrl+K, before the box has appeared: keep those letters for it.
    if (this.cmdOpen() && !document.querySelector('app-command-box input') && ev.key.length === 1 && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      ev.preventDefault();
      this.cmdSeed += ev.key;
      return;
    }
    // Ctrl+K: the go-anywhere box. Ctrl+F: search the conversation (when no dialog or floating panel is in the way).
    if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && !ev.altKey && (ev.key === 'k' || ev.key === 'K')) {
      ev.preventDefault();
      this.cmdOpen() ? this.cmdOpen.set(false) : this.openCommands();
      return;
    }
    if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && !ev.altKey && (ev.key === 'f' || ev.key === 'F')
      && this.workspaceId() && !this.cmdOpen() && this.editing() === null && !this.creatingTask() && (!this.panel() || this.theme.dock() === 'dock')) {
      ev.preventDefault();
      this.openSearch();
      return;
    }
    // Tabs: Alt+1…9 everywhere; Ctrl+Tab / Ctrl+Shift+Tab where the browser lets the page have it (the desktop app).
    if (ev.altKey && !ev.ctrlKey && !ev.metaKey && /^[1-9]$/.test(ev.key)) {
      const s = this.agent.tabs()[+ev.key - 1];
      if (s) { ev.preventDefault(); this.agent.activate(s); }
      return;
    }
    if (ev.ctrlKey && ev.key === 'Tab') {
      const list = this.agent.tabs(), i = list.indexOf(this.agent.active()!);
      if (list.length > 1) { ev.preventDefault(); this.agent.activate(list[(i + (ev.shiftKey ? -1 : 1) + list.length) % list.length]); }
      return;
    }
    // While typing (the message box stays usable while Claude works): Alt+Y allow, Alt+Shift+Y always allow, Alt+N deny.
    let key = '';
    if (ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.repeat && (ev.code === 'KeyY' || ev.code === 'KeyN')) key = ev.code === 'KeyY' ? 'a' : 'd';
    else {
      if (ev.ctrlKey || ev.altKey || ev.metaKey || ev.repeat) return;
      key = ev.key.toLowerCase();
      if (key !== 'a' && key !== 'd') return;
      const t = ev.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    }
    if ((this.panel() && this.theme.dock() !== 'dock') || this.editing() !== null || this.creatingTask()) return;
    const card = [...this.agent.entries()].reverse()
      .find((x): x is Extract<Entry, { kind: 'permission' }> => x.kind === 'permission' && !x.answered);
    if (!card || Date.now() - (card.shownAt ?? 0) < 400) return;
    ev.preventDefault();
    if (key === 'd') this.agent.answer(card, false);
    else if (ev.shiftKey && card.toolName !== 'ExitPlanMode') {
      const first = card.always?.[0];
      if (first) this.agent.answer(card, true, first);
    } else if (!ev.shiftKey) this.agent.answer(card, true);
  }
  /** Diff of a change Claude wants to make (Edit / MultiEdit / Write), for approval cards. */
  proposed = proposedPatch;
  current = computed(() => this.workspaces().find((w) => w.id === this.workspaceId()));
  /** Main workspaces, each followed by its tasks. */
  ordered = computed(() => {
    const all = this.workspaces();
    const out: Workspace[] = [];
    for (const w of all.filter((x) => !x.task)) out.push(w, ...all.filter((t) => t.task?.parentId === w.id));
    return [...out, ...all.filter((t) => t.task && !all.some((w) => w.id === t.task!.parentId))]; // orphans last
  });

  /** Title + icon of the browser tab: Working / Needs you / Done … */
  tabState = setupTabStatus((id) => this.tabName(id));

  /** Empty conversation: a greeting (in the member's manner with the voice on) over a faint pattern of her motif. */
  greeting = computed(() => this.theme.extras(this.theme.persona())?.greeting ?? GREETING.normal);
  motifBg = computed(() => motif(this.theme.extras(this.theme.current().id)?.motif ?? 'sparkles', this.theme.current().colors.accent));

  /** 25:00 (1 AM): a pill in the header, and once a night a line from the member when the voice is on. */
  twentyFive = computed(() => { this.agent.now(); return isTwentyFive(); });
  twentyFiveLine = computed(() => this.theme.extras(this.theme.persona())?.twentyFive ?? TWENTY_FIVE.normal);
  private nightDismissed = signal(readNightKey());
  nightNote = computed(() => {
    if (!this.twentyFive() || !this.theme.persona() || this.nightDismissed() === nightKey()) return '';
    return `${this.theme.current().emoji} ${this.twentyFiveLine()}`;
  });
  dismissNight() {
    try { localStorage.setItem('rinagent.25', nightKey()); } catch { /* ignore */ }
    this.nightDismissed.set(nightKey());
  }

  /** Footer while Claude works, readable even when you've scrolled up: "🎨 Ena is sketching · 14s". */
  footerStatus = computed(() => {
    const w = this.working();
    const id = this.theme.flair();
    const who = id ? `${this.theme.current().emoji} ${this.theme.current().name}` : 'Claude';
    return `${who} is ${this.theme.extras(id)?.statusVerb ?? STATUS_VERB.normal}${w.time ? ` · ${w.time}` : ''}`;
  });

  /** The "✻ Working…" line: a phrase that changes every few seconds (in the voice's manner when it's on), and the time so far. */
  private busyTick = signal(0);
  private busySince = 0;
  /** This run's shuffled phrase order, per list length (so a voice change mid-run still never repeats back to back). */
  private phraseOrders = new Map<number, number[]>();
  /** The start-up step, once it has taken long enough to notice (so a quick one doesn't flash past). */
  private startingShown = signal<'snapshot' | 'claude' | null>(null);
  working = computed(() => {
    const secs = this.busyTick();
    const startup = this.startingShown();
    if (startup) return { phrase: startup === 'claude' ? 'Starting Claude Code…' : 'Getting ready (noting your files for Undo)…', time: secs >= 3 ? elapsed(secs) : '' };
    const list = this.theme.extras(this.theme.flair())?.working ?? WORKING_PHRASES.normal;
    const step = Math.floor((secs * 1000) / PHRASE_EVERY_MS);
    let order = this.phraseOrders.get(list.length);
    if (!order) this.phraseOrders.set(list.length, (order = shuffle([...list.keys()])));
    const i = order[step % order.length];
    return { phrase: withEllipsis(list[i]), time: secs >= 3 ? elapsed(secs) : '' };
  });

  constructor() {
    this.agent.beforeRepoWrite = () => this.checkClash('commit');
    // The code map chip: its workspace's status, whenever another workspace comes to the front.
    effect(() => {
      const id = this.workspaceId();
      if (id && this.wsOf(id)?.codeMap) untracked(() => this.codemap.loadStatus(id));
    });
    setInterval(() => { if (this.agent.tabs().some((s) => s.busy())) this.secTick.set(Date.now()); }, 1000);
    // While Claude works: count seconds, and shuffle the phrases once per run so each run feels different.
    effect((onCleanup) => {
      if (!this.agent.busy()) return;
      this.busySince = Date.now();
      this.phraseOrders = new Map();
      this.busyTick.set(0);
      const timer = setInterval(() => this.busyTick.set(Math.floor((Date.now() - this.busySince) / 1000)), 1000);
      onCleanup(() => clearInterval(timer));
    });
    effect((onCleanup) => {
      const step = this.agent.starting();
      if (!step) { this.startingShown.set(null); return; }
      if (untracked(() => this.startingShown())) { this.startingShown.set(step); return; } // already showing: switch at once
      const t = setTimeout(() => this.startingShown.set(step), 600);
      onCleanup(() => clearTimeout(t));
    });
    // Switching tabs: keep the box's draft with the tab it was typed in, and bring back the new tab's own.
    effect(() => {
      const ws = this.workspaceId() ?? '';
      untracked(() => setTimeout(() => {
        if (ws === this.draftWs) return;
        if (this.draftWs) this.saveDraft(this.draftWs);
        this.draftWs = ws;
        this.loadDraft(ws);
      }));
    });
    window.addEventListener('beforeunload', () => this.saveDraft(this.draftWs));
    setInterval(() => { if (this.agent.reconnect()) this.connTick.set(Date.now()); }, 500);
    this.checkServer();
    this.restoreTabs();
    // keep the transcript scrolled to the bottom
    effect(() => {
      this.agent.entries();
      setTimeout(() => { const el = this.scroller?.nativeElement; if (el && !this.keepScroll) el.scrollTop = el.scrollHeight; });
    });
    // a different conversation (opened, new, another tab): back to showing its latest part
    effect(() => {
      const key = `${this.workspaceId()}|${this.agent.sessionId()}|${this.agent.opening()?.id ?? ''}`;
      if (key !== this.shownFor) { this.shownFor = key; untracked(() => this.showLimit.set(this.SHOW_STEP)); }
    });
  }

  /** Reloads the workspace list, and closes tabs whose workspace was deleted. */
  refreshList(then?: (list: Workspace[]) => void) {
    this.agent.workspaces().subscribe((list) => {
      this.workspaces.set(list);
      this.agent.setWorkspaceList(list);
      for (const t of this.agent.tabs()) if (!list.some((w) => w.id === t.workspaceId)) this.agent.closeTab(t);
      then?.(list);
    });
  }

  /** On startup: reopen the tabs from last time (or the first workspace); first run: ask for folders. */
  private restoreTabs() {
    this.refreshList((list) => {
      if (!list.length) { this.editing.set(''); return; }
      const saved = this.agent.savedTabs();
      const ids = saved.ids.filter((id) => list.some((w) => w.id === id));
      if (!ids.length) ids.push((list.find((w) => w.id === saved.active) ?? list[0]).id);
      for (const id of ids) this.agent.openTab(id, false);
      this.agent.openTab(ids.includes(saved.active ?? '') ? saved.active! : ids[0]);
    });
  }

  /** Warns when the page is newer than the server it's talking to (an old RinAgent still running). */
  private checkServer() {
    this.agent.info().subscribe({
      next: (i) => this.serverProblem.set(
        i.version === API_VERSION ? ''
          : i.version < API_VERSION
            ? `The RinAgent server that's running is older (v${i.version}) than this page (v${API_VERSION}), so some features will show errors.`
            : `This page is older than the RinAgent server. Reload the page.`),
      error: () => this.serverProblem.set(
        `The RinAgent server that's running is out of date, so some features (Changes, History, Help) will show 404 errors.`),
    });
  }

  reloadPage() { location.reload(); }

  resume(s: { sessionId: string; title: string }) {
    this.panel.set(null);
    if (s.sessionId === this.agent.sessionId() && !this.agent.opening()) return; // already open
    this.agent.resume(s.sessionId, s.title);
  }
  /** "1,240 / 3,100" */
  openingCount(o: { done: number; total: number }) { return `${o.done.toLocaleString()} / ${o.total.toLocaleString()}`; }

  taskClosed(id: string | null) {
    this.creatingTask.set(false);
    if (id) this.refreshList(() => this.agent.openTab(id));
  }

  editorClosed(result: string | null) {
    this.editing.set(null);
    if (result === null) return; // cancelled
    // saved → its tab reconnects (picks up new folders); deleted ('') → its tab closes
    this.refreshList(() => { if (result) this.agent.reopenTab(result); });
  }

  open(id: string) { this.agent.openTab(id); }
}

interface FoldGroup { entries: Entry[]; summary: string; added: number; removed: number; failed: number }

/** "Edited 3 files, ran 2 commands, read 4 files" for a run of tool steps. */
function summarizeSteps(tools: Extract<Entry, { kind: 'tool' }>[]): Omit<FoldGroup, 'entries'> {
  const files = (names: string[]) =>
    new Set(tools.filter((t) => names.includes(t.name)).map((t) => t.input?.file_path ?? t.input?.notebook_path ?? t.id)).size;
  const count = (names: string[]) => tools.filter((t) => names.includes(t.name)).length;
  const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;
  const parts: string[] = [];
  const edited = files(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
  if (edited) parts.push(`edited ${plural(edited, 'file')}`);
  const ran = count(['Bash', 'BashOutput', 'PowerShell']);
  if (ran) parts.push(`ran ${plural(ran, 'command')}`);
  const read = files(['Read']);
  if (read) parts.push(`read ${plural(read, 'file')}`);
  const searched = count(['Grep', 'Glob', 'LS']);
  if (searched) parts.push(searched === 1 ? 'searched once' : `searched ${searched} times`);
  const web = count(['WebFetch', 'WebSearch']);
  if (web) parts.push(`looked up ${plural(web, 'page')}`);
  const agents = count(['Task', 'Agent']);
  if (agents) parts.push(`ran ${plural(agents, 'helper agent')}`);
  const known = ['Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'Bash', 'BashOutput', 'PowerShell', 'Read', 'Grep', 'Glob', 'LS', 'WebFetch', 'WebSearch', 'Task', 'Agent'];
  const other = tools.filter((t) => !known.includes(t.name));
  if (other.length) parts.push(`${plural(other.length, 'other step')} (${[...new Set(other.map((t) => t.name))].join(', ')})`);
  const s = parts.join(', ');
  return {
    summary: s.charAt(0).toUpperCase() + s.slice(1),
    added: tools.reduce((n, t) => n + (t.diff?.added ?? 0), 0),
    removed: tools.reduce((n, t) => n + (t.diff?.removed ?? 0), 0),
    failed: tools.filter((t) => t.isError).length,
  };
}

/** A shuffled copy (Fisher–Yates). */
function shuffle<T>(a: T[]): T[] {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Which night it is, for "show the 25:00 line once a night" (the local date). */
function nightKey() {
  const d = new Date();
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}
function readNightKey() {
  try { return localStorage.getItem('rinagent.25') ?? ''; } catch { return ''; }
}

/** The searchable text of a conversation entry (what it says, and for a step its command, file, result). */
function entryText(e: Entry): string {
  switch (e.kind) {
    case 'user': case 'text': case 'error': case 'reaction': return e.text;
    case 'tool': return `${e.name} ${stringify(e.input)} ${e.result ?? ''}`;
    case 'permission': return `${e.toolName} ${stringify(e.input)}`;
    case 'question': return e.questions.map((q) => `${q.header} ${q.question} ${q.options.map((o) => o.label).join(' ')}`).join(' ');
    case 'turn': return e.files.map((f) => f.path).join(' ');
    default: return '';
  }
}
function stringify(v: unknown): string { try { return typeof v === 'string' ? v : JSON.stringify(v) ?? ''; } catch { return ''; } }
function clearHighlights() { (CSS as unknown as { highlights?: Map<string, unknown> }).highlights?.delete('rin-find'); (CSS as unknown as { highlights?: Map<string, unknown> }).highlights?.delete('rin-find-current'); }
