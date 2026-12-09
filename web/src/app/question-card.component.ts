import { Component, EventEmitter, Input, OnInit, Output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Question } from './agent.service';
import { MarkdownPipe } from './markdown.pipe';

export interface QuestionAnswer { answers: Record<string, string> | null; notes?: Record<string, string>; }

const OTHER = '__other__';

/**
 * Claude's multiple-choice questions (the AskUserQuestion tool).
 * One block per question; pick an option (or several for multi-select), or type your own answer under "Other".
 */
@Component({
  selector: 'app-question-card',
  standalone: true,
  imports: [FormsModule, MarkdownPipe],
  template: `
    <div class="card" [class.done]="answered">
      <div class="title">❓ Claude has {{ questions.length === 1 ? 'a question' : questions.length + ' questions' }}</div>

      @for (q of questions; track q.question; let qi = $index) {
        <div class="q">
          <div class="qhead">
            <span class="chip">{{ q.header }}</span>
            <span class="qtext">{{ q.question }}</span>
            @if (q.multiSelect) { <span class="hint">choose any</span> }
          </div>

          @if (answered) {
            <div class="answer">→ {{ answered[q.question] ?? '(skipped)' }}</div>
          } @else {
            <div class="options">
              @for (o of q.options; track o.label) {
                <button type="button" class="opt" [class.on]="isOn(qi, o.label)" (click)="toggle(qi, o.label, q.multiSelect)">
                  <span class="mark">{{ q.multiSelect ? (isOn(qi, o.label) ? '☑' : '☐') : (isOn(qi, o.label) ? '◉' : '○') }}</span>
                  <span class="body">
                    <b>{{ o.label }}</b>
                    @if (o.description) { <span class="desc">{{ o.description }}</span> }
                  </span>
                </button>
                @if (o.preview && isOn(qi, o.label)) {
                  <div class="preview md" [innerHTML]="o.preview | markdown: 'doc'"></div>
                }
              }
              <button type="button" class="opt" [class.on]="isOn(qi, OTHER)" (click)="toggle(qi, OTHER, q.multiSelect)">
                <span class="mark">{{ q.multiSelect ? (isOn(qi, OTHER) ? '☑' : '☐') : (isOn(qi, OTHER) ? '◉' : '○') }}</span>
                <span class="body"><b>Other</b><span class="desc">Type your own answer</span></span>
              </button>
              @if (isOn(qi, OTHER)) {
                <input class="other" [(ngModel)]="other[qi]" placeholder="Your answer…" (keydown.enter)="submit()" />
              }
            </div>
            <input class="note" [(ngModel)]="notes[qi]" placeholder="Add a note for Claude (optional)" />
          }
        </div>
      }

      @if (!answered) {
        <div class="actions">
          <button type="button" class="primary" [disabled]="!complete()" (click)="submit()">Send answer{{ questions.length > 1 ? 's' : '' }}</button>
          <button type="button" (click)="skip()">Skip</button>
          @if (!complete()) { <span class="muted">Answer {{ questions.length > 1 ? 'every question' : 'the question' }} to send</span> }
        </div>
      }
    </div>
  `,
  styles: [`
    :host { display: block; border-radius: 8px; }
    .card { border: 1px solid var(--accent); border-radius: 8px; padding: 10px 12px; display: flex; flex-direction: column; gap: 12px; background: var(--panel); }
    .card.done { border-color: var(--border); }
    .title { color: var(--accent); font-weight: bold; }
    .q { display: flex; flex-direction: column; gap: 6px; }
    .qhead { display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; }
    .chip { font-size: 11px; padding: 0 6px; border-radius: 4px; border: 1px solid var(--border); color: var(--blue); white-space: nowrap; }
    .qtext { color: var(--heading); }
    .hint { font-size: 11px; color: var(--muted); }
    .options { display: flex; flex-direction: column; gap: 4px; }
    .opt { display: flex; gap: 10px; align-items: flex-start; text-align: left; padding: 6px 10px; background: var(--panel-2); }
    .opt.on { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 9%, transparent); }
    .mark { color: var(--accent); width: 14px; flex: none; }
    .body { display: flex; flex-direction: column; }
    .desc { color: var(--muted); font-size: 12px; }
    .preview { margin: 0 0 4px 34px; padding: 8px 10px; border: 1px solid var(--border); border-radius: 6px; background: var(--bg); font-size: 12px; }
    input { font: inherit; color: var(--text); background: var(--bg); border: 1px solid var(--border); border-radius: 6px; padding: 4px 8px; }
    .other { margin-left: 34px; }
    .note { font-size: 12px; }
    .answer { color: var(--green); padding-left: 4px; }
    .actions { display: flex; gap: 8px; align-items: center; }
    .primary { border-color: var(--accent); color: var(--accent); }
    .muted { color: var(--muted); font-size: 12px; }
  `],
})
export class QuestionCardComponent implements OnInit {
  readonly OTHER = OTHER;
  @Input({ required: true }) questions: Question[] = [];
  /** Set once answered (or skipped) so the card shows a summary instead of the options. */
  @Input() answered?: Record<string, string>;
  @Output() reply = new EventEmitter<QuestionAnswer>();

  picked = signal<Set<string>[]>([]);
  other: string[] = [];
  notes: string[] = [];

  ngOnInit() {
    this.picked.set(this.questions.map(() => new Set<string>()));
  }

  isOn(qi: number, label: string) { return this.picked()[qi]?.has(label) ?? false; }

  toggle(qi: number, label: string, multi: boolean) {
    const next = this.picked().map((s) => new Set(s));
    if (multi) next[qi].has(label) ? next[qi].delete(label) : next[qi].add(label);
    else next[qi] = new Set([label]);
    this.picked.set(next);
  }

  /** The answer text for one question: chosen labels (comma-joined for multi-select), with "Other" replaced by what was typed. */
  private answerFor(qi: number): string {
    const chosen = this.questions[qi].options.map((o) => o.label).filter((l) => this.picked()[qi].has(l));
    if (this.picked()[qi].has(OTHER) && this.other[qi]?.trim()) chosen.push(this.other[qi].trim());
    return chosen.join(', ');
  }

  complete() { return this.questions.every((_, qi) => this.answerFor(qi) !== ''); }

  submit() {
    if (!this.complete()) return;
    const answers: Record<string, string> = {};
    const notes: Record<string, string> = {};
    this.questions.forEach((q, qi) => {
      answers[q.question] = this.answerFor(qi);
      if (this.notes[qi]?.trim()) notes[q.question] = this.notes[qi].trim();
    });
    this.reply.emit({ answers, notes });
  }

  skip() { this.reply.emit({ answers: null }); }
}
