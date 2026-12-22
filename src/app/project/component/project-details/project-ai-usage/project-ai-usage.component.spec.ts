// Copyright 2026 Carnegie Mellon University. All Rights Reserved.
// Released under a MIT (SEI)-style license. See LICENSE.md in the project root for license information.

import { describe, it, expect, vi } from 'vitest';
import { screen, within } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import { Observable, of, Subject, throwError } from 'rxjs';
import {
  ProjectAiUsage,
  ProjectsService,
  SystemPermission,
} from 'src/app/generated/caster-api';
import { permissionDataProviders } from 'src/app/test-utils/mock-permission-data.service';
import { ApiStub } from 'src/app/test-utils/api-stub';
import { renderComponent } from 'src/app/test-utils/render-component';
import { TestBed } from '@angular/core/testing';
import { AiUsageRefreshService } from 'src/app/shared/utilities/ai-usage-refresh.service';
import { ProjectAiUsageComponent } from './project-ai-usage.component';

const USAGE: ProjectAiUsage = {
  projectId: 'p1',
  name: 'Range',
  calls: 3,
  refused: 1,
  inputTokens: 48565,
  outputTokens: 43573,
  estimatedCostMicros: 537360,
  unpriced: [],
  byTask: [
    {
      name: 'design',
      calls: 1,
      inputTokens: 2000,
      outputTokens: 3000,
      estimatedCostMicros: 38500,
    },
    {
      name: 'terraform',
      calls: 2,
      refused: 1,
      inputTokens: 46565,
      outputTokens: 40573,
      estimatedCostMicros: 498860,
    },
  ],
};

async function renderUsage(
  answer: (projectId: string) => Observable<ProjectAiUsage>,
  inputs: { projectId: string | undefined } = { projectId: 'p1' },
  system: SystemPermission[] = [SystemPermission.ViewAICosts],
) {
  const projectsApi = {
    getProjectAiUsage: vi.fn(answer),
  } satisfies ApiStub<ProjectsService>;
  const rendered = await renderComponent(ProjectAiUsageComponent, {
    providers: [
      { provide: ProjectsService, useValue: projectsApi },
      ...permissionDataProviders({ system }),
    ],
    inputs,
  });
  return { ...rendered, projectsApi };
}

describe('ProjectAiUsageComponent', () => {
  /**
   * Verifies: without ViewAICosts the panel lists calls and tokens, and no cost column, total or unpriced note, even when the API sent costs.
   * Interacts with: ProjectsService.getProjectAiUsage; PermissionService (real) over stubbed system permissions.
   * Data: the usage with costs and an unpriced model, a user holding UseAI only.
   */
  it('shows no costs without ViewAICosts', async () => {
    const user = userEvent.setup();
    await renderUsage(
      () => of({ ...USAGE, unpriced: ['other-model'] }),
      { projectId: 'p1' },
      [SystemPermission.UseAI],
    );
    await user.click(screen.getByRole('button', { name: /AI USAGE/ }));

    expect(
      screen.queryByRole('columnheader', { name: 'Estimated cost' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/at list prices/)).not.toBeInTheDocument();
    expect(
      screen.queryByText(/recorded without a cost/),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Calls' })).toBeVisible();
  });

  /**
   * Verifies: the project's AI calls show by task in the menu's words, with tokens and each task's cost in dollars, and the total and refusals in a line above.
   * Interacts with: ProjectsService.getProjectAiUsage.
   * Data: one design draft and two Terraform drafts (one refused), $0.54 in all.
   */
  it('shows what drafting with AI used in the project, by task', async () => {
    const user = userEvent.setup();
    const { projectsApi } = await renderUsage(() => of(USAGE));

    expect(projectsApi.getProjectAiUsage).toHaveBeenCalledWith('p1');
    await user.click(screen.getByRole('button', { name: /AI USAGE/ }));

    expect(
      screen.getByText(
        /3 calls to AI models drafted for this project, about \$0\.54 at list prices\./,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/1 was declined by the model's safety checks/),
    ).toBeInTheDocument();
    const terraform = screen.getByRole('row', {
      name: /Draft or edit Terraform with AI/,
    });
    expect(within(terraform).getByText('46,565')).toBeInTheDocument();
    expect(within(terraform).getByText('$0.50')).toBeInTheDocument();
    expect(
      screen.getByRole('row', { name: /Draft Design with AI/ }),
    ).toHaveTextContent('$0.04');
    expect(screen.getByRole('row', { name: /Total/ })).toHaveTextContent(
      '$0.54',
    );
  });

  /**
   * Verifies: opening the panel reads the usage again, so a draft made since it loaded shows.
   * Interacts with: ProjectsService.getProjectAiUsage.
   * Data: three calls when the page opens, four by the time the panel is opened.
   */
  it('reads the usage again when opened', async () => {
    const user = userEvent.setup();
    let calls = 3;
    const { projectsApi } = await renderUsage(() =>
      of({ ...USAGE, calls: calls++ }),
    );

    await user.click(screen.getByRole('button', { name: /AI USAGE/ }));

    expect(projectsApi.getProjectAiUsage).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/4 calls to AI models/)).toBeInTheDocument();
  });

  /**
   * Verifies: a model with no price is left out of the total, which still shows for the rest, and is named.
   * Interacts with: ProjectsService.getProjectAiUsage.
   * Data: the usage above with a local model unpriced; the rest comes to $0.54.
   */
  it('totals what has a price and names what has none', async () => {
    const user = userEvent.setup();
    await renderUsage(() =>
      of({ ...USAGE, refused: 0, unpriced: ['local-model'] }),
    );
    await user.click(screen.getByRole('button', { name: /AI USAGE/ }));

    expect(
      screen.getByText(/about \$0\.54 at list prices/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /The estimate leaves out calls to local-model recorded without a cost\. A price added or corrected under Ai:Prices on the Caster API applies to later calls only\./,
      ),
    ).toBeInTheDocument();
  });

  /**
   * Verifies: when no model has a price there is no estimate at all, and a cost under a cent reads as such.
   * Interacts with: ProjectsService.getProjectAiUsage.
   * Data: the brief call unpriced; a design call that cost $0.006.
   */
  it('shows no estimate when nothing has a price', async () => {
    const user = userEvent.setup();
    await renderUsage(() =>
      of({
        ...USAGE,
        refused: 0,
        estimatedCostMicros: null,
        unpriced: ['local-model'],
        byTask: [
          {
            name: 'brief',
            calls: 1,
            inputTokens: 10,
            outputTokens: 10,
            estimatedCostMicros: null,
          },
          {
            name: 'design',
            calls: 1,
            inputTokens: 10,
            outputTokens: 10,
            estimatedCostMicros: 6000,
          },
        ],
      }),
    );
    await user.click(screen.getByRole('button', { name: /AI USAGE/ }));

    expect(screen.queryByText(/at list prices/)).not.toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent(
      'There is no cost estimate: the calls to local-model were recorded without a cost. A price added or corrected under Ai:Prices on the Caster API applies to later calls only.',
    );
    const brief = screen.getByRole('row', {
      name: /Terraform from a scenario brief/,
    });
    expect(brief).not.toHaveTextContent('$');
    expect(brief).toHaveTextContent('no price');
    expect(
      screen.getByRole('row', { name: /Draft Design with AI/ }),
    ).toHaveTextContent('under $0.01');
  });

  /**
   * Verifies: the note naming the unpriced models comes before the table, so usage shown in tokens only says why.
   * Interacts with: ProjectsService.getProjectAiUsage.
   * Data: two Ask AI calls on two models, neither priced.
   */
  it('says before the table why there is no cost, naming Ask AI calls as such', async () => {
    const user = userEvent.setup();
    await renderUsage(() =>
      of({
        ...USAGE,
        calls: 2,
        refused: 0,
        estimatedCostMicros: null,
        unpriced: ['us.anthropic.claude-sonnet-5-5', 'local-model'],
        byTask: [
          {
            name: 'assist',
            calls: 2,
            inputTokens: 900,
            outputTokens: 100,
            estimatedCostMicros: null,
          },
        ],
      }),
    );
    await user.click(screen.getByRole('button', { name: /AI USAGE/ }));

    const note = screen.getByRole('note');
    expect(note).toHaveTextContent(
      'There is no cost estimate: the calls to us.anthropic.claude-sonnet-5-5, local-model were recorded without a cost.',
    );
    expect(
      note.compareDocumentPosition(screen.getByRole('table')) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByRole('row', { name: /Ask AI/ })).toHaveTextContent(
      'no price',
    );
  });

  /**
   * Verifies: a project drafted without AI, or one whose usage the user may not read, shows nothing.
   * Interacts with: ProjectsService.getProjectAiUsage answering no calls, then a 403.
   * Data: zero calls; a refused request.
   */
  it.each([
    { label: 'drafted without AI', answer: () => of({ calls: 0, byTask: [] }) },
    {
      label: 'whose usage the user may not read',
      answer: () => throwError(() => ({ status: 403 })),
    },
  ])('shows nothing for a project $label', async ({ answer }) => {
    await renderUsage(answer);

    expect(
      screen.queryByRole('button', { name: /AI USAGE/ }),
    ).not.toBeInTheDocument();
  });

  /**
   * Verifies: the panel asks for nothing until it has a project, then asks for that project's usage, and drops what it showed for the last one.
   * Interacts with: ProjectsService.getProjectAiUsage.
   * Data: no project at first, then p1, then p2 with no calls.
   */
  it('follows the project it is given', async () => {
    const { fixture, projectsApi } = await renderUsage(
      (id) => of(id === 'p1' ? USAGE : { calls: 0, byTask: [] }),
      { projectId: undefined },
    );
    expect(projectsApi.getProjectAiUsage).not.toHaveBeenCalled();

    fixture.componentRef.setInput('projectId', 'p1');
    fixture.detectChanges();
    expect(projectsApi.getProjectAiUsage).toHaveBeenCalledWith('p1');
    expect(
      screen.getByRole('button', { name: /AI USAGE/ }),
    ).toBeInTheDocument();

    fixture.componentRef.setInput('projectId', 'p2');
    fixture.detectChanges();
    expect(projectsApi.getProjectAiUsage).toHaveBeenCalledWith('p2');
    expect(
      screen.queryByRole('button', { name: /AI USAGE/ }),
    ).not.toBeInTheDocument();
  });

  /**
   * Verifies: a project with no calls shows no panel, and the first draft or Ask AI request shows it, with no reload of the page.
   * Interacts with: ProjectsService.getProjectAiUsage, AiUsageRefreshService.
   * Data: the server answers no calls, then three.
   */
  it('shows the panel once the first AI request has been made', async () => {
    let usage: ProjectAiUsage = { calls: 0, byTask: [] };
    const { fixture, projectsApi } = await renderUsage(() => of(usage));
    expect(
      screen.queryByRole('button', { name: /AI USAGE/ }),
    ).not.toBeInTheDocument();

    usage = USAGE;
    TestBed.inject(AiUsageRefreshService).called();
    fixture.detectChanges();

    expect(projectsApi.getProjectAiUsage).toHaveBeenCalledTimes(2);
    expect(
      screen.getByRole('button', { name: /AI USAGE/ }),
    ).toBeInTheDocument();
  });

  /**
   * Verifies: a model priced at zero reads as free, not as a charge under a cent or as unpriced.
   * Interacts with: ProjectsService.getProjectAiUsage.
   * Data: one design call that cost 0.
   */
  it('shows a free call as $0.00', async () => {
    const user = userEvent.setup();
    await renderUsage(() =>
      of({
        ...USAGE,
        estimatedCostMicros: 0,
        byTask: [
          {
            name: 'design',
            calls: 1,
            inputTokens: 10,
            outputTokens: 10,
            estimatedCostMicros: 0,
          },
        ],
      }),
    );
    await user.click(screen.getByRole('button', { name: /AI USAGE/ }));

    expect(
      screen.getByRole('row', { name: /Draft Design with AI/ }),
    ).toHaveTextContent('$0.00');
  });

  /**
   * Verifies: a slow first answer that arrives after a newer one does not undo it.
   * Interacts with: ProjectsService.getProjectAiUsage (a Subject answered late), AiUsageRefreshService.
   * Data: the first request answers no calls after the second has answered three.
   */
  it('drops an answer that a newer request has overtaken', async () => {
    const first = new Subject<ProjectAiUsage>();
    const second = of(USAGE);
    let calls = 0;
    const { fixture } = await renderUsage(() =>
      ++calls === 1 ? first : second,
    );

    TestBed.inject(AiUsageRefreshService).called();
    fixture.detectChanges();
    first.next({ calls: 0, byTask: [] });
    fixture.detectChanges();

    expect(
      screen.getByRole('button', { name: /AI USAGE/ }),
    ).toBeInTheDocument();
  });
});
