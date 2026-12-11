// Copyright 2021 Carnegie Mellon University. All Rights Reserved.
// Released under a MIT (SEI)-style license. See LICENSE.md in the project root for license information.

import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  HostListener,
  NgZone,
  OnChanges,
  OnDestroy,
  inject,
  input,
  output,
  viewChild,
} from '@angular/core';
import { ISubscription } from '@microsoft/signalr';
import { Run, RunStatus } from 'src/app/generated/caster-api';
import {
  OUTPUT_ACCESS_REVOKED,
  SignalRService,
} from 'src/app/shared/signalr/signalr.service';
import { ITerminalOptions, Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { CdkDrag } from '@angular/cdk/drag-drop';
import { MatIcon } from '@angular/material/icon';
import { MatTooltip } from '@angular/material/tooltip';
import { MatIconButton } from '@angular/material/button';

@Component({
  selector: 'cas-run',
  templateUrl: './run.component.html',
  styleUrls: ['./run.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CdkDrag, MatIcon, MatTooltip, MatIconButton],
})
export class RunComponent implements AfterViewInit, OnChanges, OnDestroy {
  private signalRService = inject(SignalRService);
  private ngZone = inject(NgZone);

  readonly run = input<Run>(undefined);
  readonly loading = input<boolean>(undefined);
  readonly planOutput = output<string>();
  readonly applyOutput = output<string>();

  output = '';
  streamSub: ISubscription<any>;
  status: RunStatus;
  isPlan = false;
  isApply = false;
  height: number;
  width: number;

  private preventScroll = false;

  readonly eleXterm = viewChild<ElementRef>('xterm');
  readonly dragHandleBottom = viewChild<ElementRef>('dragHandleBottom');

  // there is no infinite scrolling for xterm.  Set number of lines to very large number!
  xtermOptions: ITerminalOptions = {
    convertEol: true,
    scrollback: 9999999,
  };
  xterm: Terminal = new Terminal(this.xtermOptions);
  fitAddon: FitAddon = new FitAddon();

  constructor() {
    window.addEventListener('wheel', this.scroll, { passive: false });
  }

  ngAfterViewInit() {
    this.openTerminal();
    this.setAllHandleTransform();
  }

  ngOnDestroy() {
    this.disposeStream();
    this.xterm.dispose();
    window.removeEventListener('wheel', this.scroll);
  }

  private disposeStream() {
    if (this.streamSub != null) {
      this.streamSub.dispose();
    }
  }

  openTerminal() {
    this.xterm.loadAddon(this.fitAddon);
    this.xterm.open(this.eleXterm().nativeElement);
    this.fitAddon.fit();
  }

  ngOnChanges() {
    if (!this.shouldStartStream()) {
      return;
    }

    this.disposeStream();
    this.resetOutput();

    const run = this.run();
    if (run.applyId !== null) {
      this.isApply = true;

      if (run.apply != null) {
        this.addOutput(run.apply.output);
        return;
      } else {
        this.signalRService.startConnection().then(() => {
          this.stream(
            this.signalRService.streamApplyOutput(this.run().applyId),
          );
        });
      }
    } else if (run.planId !== null) {
      this.isPlan = true;

      if (run.plan != null) {
        this.addOutput(run.plan.output);
        return;
      } else {
        this.signalRService.startConnection().then(() => {
          this.stream(this.signalRService.streamPlanOutput(this.run().planId));
        });
      }
    }
  }

  private stream(streamResult) {
    if (streamResult) {
      this.streamSub = streamResult.subscribe({
        next: (item: string) => {
          this.addOutput(item);
        },
        complete: () => {
          if (this.isApply) {
            this.applyOutput.emit(this.output);
          } else if (this.isPlan) {
            this.planOutput.emit(this.output);
          }
        },
        error: (err: unknown) => {
          // A stream that ends early is not the whole output, whatever ended it.
          const message =
            err instanceof Error
              ? err.message
              : typeof err === 'string'
                ? err
                : '';
          if (message.includes(OUTPUT_ACCESS_REVOKED)) {
            this.addOutput(
              '\r\n\r\nYou no longer have access to this output.\r\n',
            );
          } else {
            console.log(err);
            this.addOutput(
              '\r\n\r\nThe output stopped before the run finished. Reload to see the rest.\r\n',
            );
          }
        },
      });
    } else {
      this.addOutput('Loading...');
    }
  }

  private addOutput(output: string) {
    this.output = this.output + output;
    this.xterm.write(output);
    this.fitAddon.fit();
  }

  private resetOutput() {
    this.output = '';
    this.xterm.clear();
  }

  private setStatus() {
    const run = this.run();
    this.status = run.status == null ? null : run.status;
  }

  private shouldStartStream(): boolean {
    const run = this.run();
    if (run == null) {
      return false;
    } else if (
      this.status == null &&
      run.status !== RunStatus.Queued &&
      run.status !== RunStatus.ApplyQueued
    ) {
      // if we haven't started streaming yet and there is something to stream, start stream
      this.setStatus();
      return true;
    } else if (this.status === run.status) {
      // if status has not changed, don't restart stream
      this.setStatus();
      return false;
    }

    switch (run.status) {
      case RunStatus.Planning: {
        this.setStatus();
        return true;
      }
      case RunStatus.Planned: {
        if (this.status === RunStatus.Planning) {
          // if we were already streaming planning, don't restart stream when planning finished
          this.setStatus();
          return false;
        }
        break;
      }
      case RunStatus.Applying: {
        this.setStatus();
        return true;
      }
      case RunStatus.Applied: {
        if (
          this.status === RunStatus.Applying ||
          this.status === RunStatus.AppliedStateError
        ) {
          // if we were already streaming applying, don't restart stream when applying finished
          this.setStatus();
          return false;
        }
        break;
      }
      case RunStatus.Failed: {
        if (
          this.status === RunStatus.Planning ||
          this.status === RunStatus.Applying ||
          this.status === RunStatus.FailedStateError
        ) {
          // if we were already streaming applying, don't restart stream when applying finished
          this.setStatus();
          return false;
        }
        break;
      }
      default: {
        this.setStatus();
        return false;
      }
    }

    return true;
  }

  fullscreen() {
    const elem = this.eleXterm().nativeElement;

    // save current height to restore after fullscreen
    this.height = elem.offsetHeight;

    if (elem.requestFullscreen) {
      elem.requestFullscreen();
    } else if (elem.mozRequestFullScreen) {
      /* Firefox */
      elem.mozRequestFullScreen();
    } else if (elem.webkitRequestFullscreen) {
      /* Chrome, Safari and Opera */
      elem.webkitRequestFullscreen();
    } else if (elem.msRequestFullscreen) {
      /* IE/Edge */
      elem.msRequestFullscreen();
    }

    elem.style.height = window.outerHeight + 'px';
    this.fitAddon.fit();
  }

  @HostListener('document:fullscreenchange')
  @HostListener('document:webkitfullscreenchange')
  @HostListener('document:mozfullscreenchange')
  @HostListener('document:MSFullscreenChange')
  fullscreenmode() {
    // return to previous height when exiting fullscreen
    if (document.fullscreenElement == null) {
      this.eleXterm().nativeElement.style.height = this.height + 'px';
      this.setAllHandleTransform();
      this.fitAddon.fit();
    }
  }

  setAllHandleTransform() {
    const rect = this.eleXterm().nativeElement.getBoundingClientRect();
    this.setHandleTransform(this.dragHandleBottom().nativeElement, rect, 'y');
  }

  setHandleTransform(
    dragHandle: HTMLElement,
    targetRect: ClientRect | DOMRect,
    position: 'x' | 'y' | 'both',
  ) {
    const dragRect = dragHandle.getBoundingClientRect();
    const translateX = targetRect.width - dragRect.width;
    const translateY = targetRect.height - dragRect.height;

    if (position === 'x') {
      dragHandle.style.transform = `translate3d(${translateX}px, 0, 0)`;
    }

    if (position === 'y') {
      dragHandle.style.transform = `translate3d(0, ${translateY}px, 0)`;
    }

    if (position === 'both') {
      dragHandle.style.transform = `translate3d(${translateX}px, ${translateY}px, 0)`;
    }
  }

  dragMove(dragHandle: HTMLElement) {
    this.ngZone.runOutsideAngular(() => {
      this.resize(dragHandle, this.eleXterm().nativeElement);
    });

    this.fitAddon.fit();
  }

  resize(dragHandle: HTMLElement, target: HTMLElement) {
    const dragRect = dragHandle.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();

    const width = dragRect.left - targetRect.left + dragRect.width;
    const height = dragRect.top - targetRect.top + dragRect.height;

    target.style.width = width + 'px';
    target.style.height = height + 'px';

    this.setAllHandleTransform();
  }

  @HostListener('mouseenter')
  onMouseEnter() {
    this.preventScroll = true;
  }

  @HostListener('mouseout')
  onMouseOut() {
    this.preventScroll = false;
  }

  @HostListener('mouseover')
  onMouseOver() {
    this.preventScroll = true;
  }

  // prevent page from scrolling when terminal is scrolled
  scroll = (event: Event): void => {
    if (this.preventScroll) {
      event.stopPropagation();
      event.preventDefault();
    }
  };
}
