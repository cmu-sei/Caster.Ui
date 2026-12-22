// Copyright 2026 Carnegie Mellon University. All Rights Reserved.
// Released under a MIT (SEI)-style license. See LICENSE.md in the project root for license information.

import {
  ChangeDetectionStrategy,
  Component,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { DecimalPipe } from '@angular/common';
import {
  MatAccordion,
  MatExpansionPanel,
  MatExpansionPanelHeader,
  MatExpansionPanelTitle,
} from '@angular/material/expansion';
import { MatIcon } from '@angular/material/icon';
import { MatDivider } from '@angular/material/list';
import { toSignal } from '@angular/core/rxjs-interop';
import { take } from 'rxjs/operators';
import { PermissionService } from 'src/app/permissions/permission.service';
import {
  ProjectAiUsage,
  ProjectsService,
  SystemPermission,
} from 'src/app/generated/caster-api';
import { AiUsageRefreshService } from 'src/app/shared/utilities/ai-usage-refresh.service';

/**
 * What drafting with AI used in this project: every call to an AI model made
 * for one of its directories, by task, with an estimate of the cost from the
 * prices the server is configured with. Shows nothing for a project drafted
 * without AI, or for a user who may not read it.
 */
@Component({
  selector: 'cas-project-ai-usage',
  templateUrl: './project-ai-usage.component.html',
  styleUrls: ['./project-ai-usage.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatAccordion,
    MatExpansionPanel,
    MatExpansionPanelHeader,
    MatExpansionPanelTitle,
    MatIcon,
    MatDivider,
    DecimalPipe,
  ],
})
export class ProjectAiUsageComponent {
  private projectsService = inject(ProjectsService);
  private refresh = inject(AiUsageRefreshService);
  private permissionService = inject(PermissionService);

  /** Without ViewAICosts the API sends no costs, and the panel has no cost column. */
  readonly canViewAICosts = toSignal(
    this.permissionService.hasPermission(SystemPermission.ViewAICosts),
    { initialValue: false },
  );

  readonly projectId = input<string>(undefined);
  readonly usage = signal<ProjectAiUsage | undefined>(undefined);

  private static readonly labels: Record<string, string> = {
    design: 'Draft Design with AI',
    terraform: 'Draft or edit Terraform with AI',
    brief: 'Terraform from a scenario brief',
    assist: 'Ask AI',
  };

  constructor() {
    // the project page keeps this panel when it switches project
    effect(() => {
      const projectId = this.projectId();
      this.usage.set(undefined);
      if (projectId) {
        this.load(projectId);
      }
    });
    // a draft or an Ask AI request made since: the first one shows a panel that was hidden
    effect(() => {
      if (this.refresh.calls() > 0) {
        const projectId = untracked(() => this.projectId());
        if (projectId) {
          this.load(projectId);
        }
      }
    });
  }

  /** Each opening reads again, so a draft made since shows. */
  onExpanded() {
    const projectId = this.projectId();
    if (projectId) {
      this.load(projectId);
    }
  }

  private latest = 0;

  private load(projectId: string) {
    const request = ++this.latest;
    this.projectsService
      .getProjectAiUsage(projectId)
      .pipe(take(1))
      .subscribe({
        next: (usage) => {
          // an answer for a project the page has since left is dropped
          // and so is an answer that a newer request has overtaken
          if (projectId === this.projectId() && request === this.latest) {
            this.usage.set(usage?.calls ? usage : undefined);
          }
        },
        // usage is extra information; without it the page is the same
        error: () => {
          if (request === this.latest) {
            this.usage.set(undefined);
          }
        },
      });
  }

  label(task: string): string {
    return ProjectAiUsageComponent.labels[task] ?? task;
  }

  hasCost(micros: number | null | undefined): boolean {
    return micros !== null && micros !== undefined;
  }

  // a cell with calls but no estimate says why, rather than standing empty
  cost(micros: number | null | undefined, calls: number | undefined): string {
    return this.hasCost(micros)
      ? this.dollars(micros)
      : calls
        ? 'no price'
        : '';
  }

  // the server counts in millionths of a dollar; a planner reads dollars and cents
  dollars(micros: number | null | undefined): string {
    if (!this.hasCost(micros)) {
      return '';
    }
    // a model priced at zero is free, which is not a small charge
    return micros > 0 && micros < 10_000
      ? 'under $0.01'
      : `$${(micros / 1_000_000).toFixed(2)}`;
  }
}
