import { Directive, ElementRef, HostListener, Input, OnDestroy, inject } from '@angular/core';

/**
 * A tooltip in the theme's colours: `<button tip="What this does">`.
 * Shows after a short hover, or straight away when the element gets keyboard focus; Esc, a click,
 * scrolling or leaving hides it. Screen readers get the text through aria-describedby.
 * One bubble is shared by the whole page (`#rin-tip`, styled in styles.css).
 *
 * Disabled buttons get no mouse events, so put the tip on a wrapper around them.
 */
@Directive({ selector: '[tip]', standalone: true })
export class TipDirective implements OnDestroy {
  @Input() tip: string | null | undefined = '';
  private el = inject(ElementRef<HTMLElement>).nativeElement as HTMLElement;
  private timer?: ReturnType<typeof setTimeout>;
  private static current?: TipDirective;
  private static bubble?: HTMLDivElement;
  private static hiddenAt = 0;

  private static get box(): HTMLDivElement {
    if (!TipDirective.bubble) {
      const b = document.createElement('div');
      b.id = 'rin-tip';
      b.setAttribute('role', 'tooltip');
      document.body.appendChild(b);
      const hide = () => TipDirective.current?.hide();
      document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hide(); }, true);
      window.addEventListener('scroll', hide, true);
      window.addEventListener('resize', hide);
      TipDirective.bubble = b;
    }
    return TipDirective.bubble;
  }

  @HostListener('pointerenter', ['$event']) onEnter(e: PointerEvent) {
    if (e.pointerType !== 'mouse') return; // touch: the tap does the job
    clearTimeout(this.timer);
    // Moving from one tip to the next is instant, like native tooltips.
    const warm = TipDirective.current || Date.now() - TipDirective.hiddenAt < 400;
    this.timer = setTimeout(() => this.show(), warm ? 0 : 450);
  }
  @HostListener('pointerleave') @HostListener('pointerdown') @HostListener('blur') onLeave() { this.hide(); }
  @HostListener('focus') onFocus() {
    if (this.el.matches(':focus-visible')) this.show();
  }

  private show() {
    const text = (this.tip ?? '').trim();
    if (!text || !this.el.isConnected) return;
    if (TipDirective.current && TipDirective.current !== this) TipDirective.current.hide();
    const b = TipDirective.box;
    b.textContent = text;
    b.classList.add('on');
    TipDirective.current = this;
    this.el.setAttribute('aria-describedby', 'rin-tip');
    // Below the element, or above when there's no room; kept inside the window.
    const r = this.el.getBoundingClientRect();
    const w = b.offsetWidth, h = b.offsetHeight, gap = 7, pad = 8;
    const below = r.bottom + gap + h <= window.innerHeight - pad || r.top - gap - h < pad;
    const top = below ? r.bottom + gap : r.top - gap - h;
    const left = Math.min(Math.max(pad, r.left + r.width / 2 - w / 2), window.innerWidth - w - pad);
    b.style.top = `${Math.round(top)}px`;
    b.style.left = `${Math.round(left)}px`;
    b.dataset['side'] = below ? 'below' : 'above';
  }

  private hide() {
    clearTimeout(this.timer);
    if (TipDirective.current !== this) return;
    TipDirective.current = undefined;
    TipDirective.hiddenAt = Date.now();
    TipDirective.bubble?.classList.remove('on');
    if (this.el.getAttribute('aria-describedby') === 'rin-tip') this.el.removeAttribute('aria-describedby');
  }

  ngOnDestroy() { this.hide(); }
}
