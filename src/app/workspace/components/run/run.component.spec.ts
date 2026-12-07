// Copyright 2026 Carnegie Mellon University. All Rights Reserved.
// Released under a MIT (SEI)-style license. See LICENSE.md in the project root for license information.

import { describe, it, expect, vi } from 'vitest';
import { DragDropModule } from '@angular/cdk/drag-drop';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatTooltipModule } from '@angular/material/tooltip';
import { IStreamResult, IStreamSubscriber } from '@microsoft/signalr';
import { Run, RunStatus } from 'src/app/generated/caster-api';
import { SignalRService } from 'src/app/shared/signalr/signalr.service';
import { mockMatchMedia } from 'src/app/test-utils/match-media';
import { renderComponent } from 'src/app/test-utils/render-component';
import {
  captureUnhandledRxErrors,
  flush,
} from 'src/app/test-utils/unhandled-rx-errors';
import { RunComponent } from './run.component';

/** A hub stream that sends the given chunks, then completes. */
function streamOf(chunks: string[]): IStreamResult<string> {
  return {
    subscribe: (subscriber: IStreamSubscriber<string>) => {
      chunks.forEach((c) => subscriber.next(c));
      subscriber.complete();
      return { dispose: vi.fn() };
    },
  };
}

/** A hub stream that sends the given chunks, then fails with `error`. */
function streamFailing(chunks: string[], error: Error): IStreamResult<string> {
  return {
    subscribe: (subscriber: IStreamSubscriber<string>) => {
      chunks.forEach((c) => subscriber.next(c));
      subscriber.error(error);
      return { dispose: vi.fn() };
    },
  };
}

async function renderRun(
  run: Run,
  signalROverrides: Partial<
    Pick<
      SignalRService,
      'startConnection' | 'streamPlanOutput' | 'streamApplyOutput'
    >
  > = {},
) {
  mockMatchMedia();
  const signalR = {
    startConnection: vi.fn(() => Promise.resolve()),
    streamPlanOutput: vi.fn((_planId: string) =>
      streamOf(['Plan: ', '1 to add']),
    ),
    streamApplyOutput: vi.fn((_applyId: string) => streamOf([])),
    ...signalROverrides,
  } satisfies Pick<
    SignalRService,
    'startConnection' | 'streamPlanOutput' | 'streamApplyOutput'
  >;
  const planOutput = vi.fn<(output: string) => void>();
  const applyOutput = vi.fn<(output: string) => void>();
  const view = await renderComponent(RunComponent, {
    imports: [DragDropModule, MatIconModule, MatTooltipModule, MatButtonModule],
    providers: [{ provide: SignalRService, useValue: signalR }],
    inputs: { run, loading: false },
    on: { planOutput, applyOutput },
  });
  await view.fixture.whenStable();
  const firstLine = () =>
    view.fixture.componentInstance.xterm.buffer.active
      .getLine(0)
      ?.translateToString(true);
  const lines = () => {
    const buffer = view.fixture.componentInstance.xterm.buffer.active;
    return Array.from({ length: buffer.length }, (_, i) =>
      buffer.getLine(i)?.translateToString(true),
    ).filter((x) => x);
  };
  return { ...view, signalR, planOutput, applyOutput, firstLine, lines };
}

describe('RunComponent', () => {
  /**
   * Verifies: a failed connection start escapes and leaves the terminal empty without opening an output stream (current behavior).
   * Interacts with: SignalRService.startConnection, real xterm Terminal, output emitters, captureUnhandledRxErrors.
   * Data: applying or planning run without stored output; connection start rejects.
   */
  it.each<{ label: string; run: Run }>([
    {
      label: 'apply',
      run: {
        id: 'run1',
        status: RunStatus.Applying,
        planId: 'pl1',
        applyId: 'ap1',
      },
    },
    {
      label: 'plan',
      run: {
        id: 'run1',
        status: RunStatus.Planning,
        planId: 'pl1',
        applyId: null,
      },
    },
  ])('leaves a rejected $label connection start unhandled', async ({ run }) => {
    const failure = new Error('hub connection start failed');
    const errors = captureUnhandledRxErrors();
    const { signalR, planOutput, applyOutput, firstLine } = await renderRun(
      run,
      {
        startConnection: () => Promise.reject(failure),
      },
    );
    await flush();

    expect(errors).toEqual([failure]);
    expect(firstLine()).toBe('');
    expect(signalR.streamPlanOutput).not.toHaveBeenCalled();
    expect(signalR.streamApplyOutput).not.toHaveBeenCalled();
    expect(planOutput).not.toHaveBeenCalled();
    expect(applyOutput).not.toHaveBeenCalled();
  });

  /**
   * Verifies: a planned run with its plan loaded writes the plan output without streaming.
   * Interacts with: the real xterm Terminal (with mockMatchMedia), SignalRService (stub, not streamed).
   * Data: run Planned with plan output "Plan: 2 to add".
   */
  it('shows the stored plan output', async () => {
    const { signalR, firstLine } = await renderRun({
      id: 'run1',
      status: RunStatus.Planned,
      planId: 'pl1',
      applyId: null,
      plan: { id: 'pl1', output: 'Plan: 2 to add' },
    });

    expect(firstLine()).toBe('Plan: 2 to add');
    expect(signalR.streamPlanOutput).not.toHaveBeenCalled();
  });

  /**
   * Verifies: a planning run without stored output streams the plan from the hub and emits the full output when the stream completes.
   * Interacts with: SignalRService.startConnection and streamPlanOutput (stub), the planOutput output.
   * Data: run Planning, plan not loaded; stream chunks "Plan: " and "1 to add".
   */
  it('streams the plan output of a planning run', async () => {
    const { signalR, planOutput, firstLine } = await renderRun({
      id: 'run1',
      status: RunStatus.Planning,
      planId: 'pl1',
      applyId: null,
    });

    expect(signalR.streamPlanOutput).toHaveBeenCalledWith('pl1');
    expect(planOutput).toHaveBeenCalledWith('Plan: 1 to add');
    expect(firstLine()).toBe('Plan: 1 to add');
  });

  /**
   * Verifies: a plan stream the API ends because the reader lost access says so in the terminal, and is not emitted as the whole output.
   * Interacts with: SignalRService.streamPlanOutput (stub that errors), the planOutput output.
   * Data: run Planning, plan not loaded; one chunk, then the API's HubException message.
   */
  it('says so when the output stream is revoked', async () => {
    const { planOutput, lines } = await renderRun(
      { id: 'run1', status: RunStatus.Planning, planId: 'pl1', applyId: null },
      {
        streamPlanOutput: vi.fn(() =>
          streamFailing(
            ['Plan: '],
            new Error(
              'An error occurred on the server while streaming results. HubException: You no longer have access to this output.',
            ),
          ),
        ),
      },
    );
    await flush();

    expect(lines()).toEqual([
      'Plan: ',
      'You no longer have access to this output.',
    ]);
    expect(planOutput).not.toHaveBeenCalled();
  });

  /**
   * Verifies: an apply stream the API ends because the reader lost access says so in the terminal, and is not emitted as the apply's output.
   * Interacts with: SignalRService.streamApplyOutput (stub that errors), the applyOutput output.
   * Data: run Applying, apply not loaded; one chunk, then the API's streaming error.
   */
  it('says so when the apply output stream is revoked', async () => {
    const { applyOutput, lines } = await renderRun(
      { id: 'run1', status: RunStatus.Applying, planId: 'pl1', applyId: 'ap1' },
      {
        streamApplyOutput: vi.fn(() =>
          streamFailing(
            ['Applying '],
            new Error(
              'An error occurred on the server while streaming results. HubException: You no longer have access to this output.',
            ),
          ),
        ),
      },
    );
    await flush();

    expect(lines()).toEqual([
      'Applying ',
      'You no longer have access to this output.',
    ]);
    expect(applyOutput).not.toHaveBeenCalled();
  });

  /**
   * Verifies: a stream that fails for any other reason still says the output stopped early, rather than leaving it looking complete.
   * Interacts with: SignalRService.streamPlanOutput (stub that errors), the planOutput output.
   * Data: run Planning; one chunk, then a generic streaming error.
   */
  it('says the output stopped early when the stream fails otherwise', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { planOutput, lines } = await renderRun(
      { id: 'run1', status: RunStatus.Planning, planId: 'pl1', applyId: null },
      {
        streamPlanOutput: vi.fn(() =>
          streamFailing(
            ['Plan: '],
            new Error(
              'An error occurred on the server while streaming results.',
            ),
          ),
        ),
      },
    );
    await flush();

    expect(lines()).toEqual([
      'Plan: ',
      'The output stopped before the run finished. Reload to see the rest.',
    ]);
    expect(planOutput).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalled();
  });
});
