// Copyright 2026 Carnegie Mellon University. All Rights Reserved.
// Released under a MIT (SEI)-style license. See LICENSE.md in the project root for license information.

import { describe, it, expect, vi } from 'vitest';
import { Component, input, output } from '@angular/core';
import { By } from '@angular/platform-browser';
import { screen } from '@testing-library/angular';
import { of, Subject } from 'rxjs';
import { Router } from '@angular/router';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatDividerModule } from '@angular/material/divider';
import { MatIconModule } from '@angular/material/icon';
import { MatSidenavModule } from '@angular/material/sidenav';
import { MatToolbarModule } from '@angular/material/toolbar';
import { ComnAuthService } from '@cmusei/crucible-common';
import { ResizableModule } from 'angular-resizable-element';
import { User as OidcUser } from 'oidc-client-ts';
import {
  Project,
  ProjectPermissionsClaim,
  ProjectPermissionsService,
  SystemPermission,
} from 'src/app/generated/caster-api';
import {
  HubSubscription,
  SignalRService,
} from 'src/app/shared/signalr/signalr.service';
import { TopbarView } from 'src/app/shared/components/top-bar/topbar.models';
import { ApiStub } from 'src/app/test-utils/api-stub';
import { permissionDataProviders } from 'src/app/test-utils/mock-permission-data.service';
import { renderComponent } from 'src/app/test-utils/render-component';
import { ProjectStore } from '../../../state/project-store.service';
import { ProjectObjectType, ProjectUI } from '../../../state/project.model';
import { ProjectCollapseContainerComponent } from './project-collapse-container.component';
import { ProjectComponent } from 'src/app/project/component/project-details/project/project.component';
import { ProjectNavigationContainerComponent } from 'src/app/project/component/project-details/project-navigation-container/project-navigation-container.component';
import { TopbarComponent } from 'src/app/shared/components/top-bar/topbar.component';
import { InventoryPanelComponent } from 'src/app/inventory/components/inventory-panel/inventory-panel.component';
import { ProjectAiUsageComponent } from '../project-ai-usage/project-ai-usage.component';
import { ProjectAssistantComponent } from '../project-assistant/project-assistant.component';
import userEvent from '@testing-library/user-event';

@Component({
  selector: 'cas-project-navigation',
  template: '',
})
class ProjectNavigationStub {}

// keeps the page's own actions, as the top bar does
@Component({
  selector: 'cas-topbar',
  template: '<ng-content select="[casTopbarActions]" />',
})
class TopbarStub {
  readonly title = input<string>(undefined);
  readonly topbarView = input<TopbarView>(undefined);
  readonly sidenav = input<unknown>(undefined);
  readonly projectId = input<string>(undefined);
  readonly sidenavToggle = output<boolean>();
  readonly editMemberships = output<void>();
}

@Component({ selector: 'cas-project', template: '' })
class ProjectStub {
  readonly loading = input<boolean>(undefined);
  readonly project = input<Project>(undefined);
  readonly projectUI = input<ProjectUI>(undefined);
  readonly closeTab = output<string>();
  readonly tabChanged = output<unknown>();
}

@Component({ selector: 'cas-inventory-panel', template: '' })
class InventoryPanelStub {
  readonly projectId = input<string>(undefined);
}

@Component({ selector: 'cas-project-ai-usage', template: '' })
class ProjectAiUsageStub {
  readonly projectId = input<string>(undefined);
}

@Component({ selector: 'cas-project-assistant', template: '' })
class ProjectAssistantStub {
  readonly projectId = input<string>(undefined);
  readonly directoryId = input<string>(undefined);
  readonly workspaceId = input<string>(undefined);
  readonly closePanel = output<void>();
}

/**
 * Renders the project page with project p1 Range already active, over the
 * REAL PermissionService primed with the given system permissions.
 */
async function renderContainer(
  system: SystemPermission[] = [],
  connectionStarted: Promise<void> = Promise.resolve(),
) {
  const revoked = new Subject<HubSubscription[]>();
  const signalR = {
    startConnection: vi.fn(() => connectionStarted),
    joinProject: vi.fn(),
    leaveProject: vi.fn(),
    subscriptionsRevoked$: revoked.asObservable(),
  } satisfies Pick<
    SignalRService,
    'startConnection' | 'joinProject' | 'leaveProject' | 'subscriptionsRevoked$'
  >;
  const projectPermissionsApi = {
    getMyProjectPermissions: vi.fn((_projectId?: string) =>
      of<ProjectPermissionsClaim[]>([]),
    ),
  } satisfies ApiStub<ProjectPermissionsService>;
  const auth = {
    user$: of(
      new OidcUser({
        access_token: '',
        token_type: 'Bearer',
        profile: { sub: 'u1', name: 'Ada', iss: '', aud: '', exp: 0, iat: 0 },
      }),
    ),
  } satisfies Pick<ComnAuthService, 'user$'>;
  const { fixture } = await renderComponent(ProjectCollapseContainerComponent, {
    childStubs: [
      {
        replace: ProjectNavigationContainerComponent,
        with: ProjectNavigationStub,
      },
      { replace: TopbarComponent, with: TopbarStub },
      { replace: ProjectComponent, with: ProjectStub },
      { replace: InventoryPanelComponent, with: InventoryPanelStub },
      { replace: ProjectAiUsageComponent, with: ProjectAiUsageStub },
      { replace: ProjectAssistantComponent, with: ProjectAssistantStub },
    ],
    imports: [
      MatSidenavModule,
      MatToolbarModule,
      MatIconModule,
      MatDividerModule,
      ResizableModule,
    ],
    providers: [
      ...permissionDataProviders({ system }),
      { provide: SignalRService, useValue: signalR },
      {
        provide: ProjectPermissionsService,
        useValue: projectPermissionsApi,
      },
      { provide: ComnAuthService, useValue: auth },
    ],
    // The project is active before the page opens, as after the project
    // route resolves.
    configureTestBed: (testBed) => {
      const store = testBed.inject(ProjectStore);
      store.set([{ id: 'p1', name: 'Range' }]);
      store.setActive('p1');
      store.ui.setActive('p1');
    },
  });
  await fixture.whenStable();
  fixture.detectChanges();
  return { fixture, signalR, projectPermissionsApi, revoked };
}

describe('ProjectCollapseContainerComponent', () => {
  /**
   * Verifies: once a project is active the page joins its hub group, loads its permission claims, and shows the project in the top bar and the project view.
   * Interacts with: real ProjectStore and ProjectQuery, SignalRService.joinProject (stub), ProjectPermissionsService.getMyProjectPermissions (stub), ComnAuthService.user$ (stub).
   * Data: active project p1 Range.
   */
  it('shows the active project', async () => {
    const { fixture, signalR, projectPermissionsApi } = await renderContainer();

    expect(signalR.joinProject).toHaveBeenCalledWith('p1');
    expect(projectPermissionsApi.getMyProjectPermissions).toHaveBeenCalledWith(
      'p1',
    );
    const topbar: TopbarStub = fixture.debugElement.query(
      By.directive(TopbarStub),
    ).componentInstance;
    expect(topbar.title()).toBe('Range');
    expect(topbar.projectId()).toBe('p1');
    const project: ProjectStub = fixture.debugElement.query(
      By.directive(ProjectStub),
    ).componentInstance;
    expect(project.project().id).toBe('p1');
    expect(screen.getByRole('heading', { name: 'Caster' })).toBeInTheDocument();
  });

  /**
   * Verifies: the side panel holds the AI usage panel for the active project, which decides for itself whether it has anything to show.
   * Interacts with: real ProjectStore and ProjectQuery.
   * Data: active project p1 Range.
   */
  it('gives the AI usage panel the active project', async () => {
    const { fixture } = await renderContainer();

    const usage = fixture.debugElement.query(By.directive(ProjectAiUsageStub))
      .componentInstance as ProjectAiUsageStub;
    expect(usage.projectId()).toBe('p1');
  });

  /**
   * Verifies: every project member gets the Inventory panel, for the active project; it lists only the connections assigned to the project.
   * Interacts with: the panel stub's projectId input.
   * Data: active project p1 Range; ViewProjects only.
   */
  it("shows the Inventory panel for the project's members", async () => {
    const { fixture } = await renderContainer([SystemPermission.ViewProjects]);

    const panel = fixture.debugElement.query(By.directive(InventoryPanelStub));
    expect(panel).not.toBeNull();
    expect(panel.componentInstance.projectId()).toBe('p1');
  });

  /**
   * Verifies: whoever may edit the project gets Ask AI in the top bar, which opens the panel beside the tabs for the
   * active project and closes it again from the panel.
   * Interacts with: PermissionService.canEditProject (real) over stubbed system permissions.
   * Data: active project p1 Range; system permission EditProjects.
   */
  it('opens and closes Ask AI for a user who may edit the project', async () => {
    const user = userEvent.setup();
    const { fixture } = await renderContainer([
      SystemPermission.EditProjects,
      SystemPermission.UseAI,
    ]);
    const assistant = () =>
      fixture.debugElement.query(By.directive(ProjectAssistantStub));
    expect(assistant()).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Ask AI' }));
    fixture.detectChanges();

    const panel = assistant().componentInstance as ProjectAssistantStub;
    expect(panel.projectId()).toBe('p1');
    expect(screen.getByRole('button', { name: 'Ask AI' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    panel.closePanel.emit();
    fixture.detectChanges();
    expect(assistant()).toBeNull();
  });

  /**
   * Verifies: the Ask AI button is a real Material icon button, so it is drawn like the bar's other icon buttons.
   * Interacts with: MatIconButton (real), the Ask AI button.
   * Data: system permission EditProjects.
   */
  it('draws Ask AI as a Material icon button', async () => {
    await renderContainer([
      SystemPermission.EditProjects,
      SystemPermission.UseAI,
    ]);

    expect(screen.getByRole('button', { name: 'Ask AI' })).toHaveClass(
      'mat-mdc-icon-button',
    );
  });

  /**
   * Verifies: the Ask AI panel stays in the page, opened and closed, so the page takes back its width when it closes.
   * Interacts with: MatSidenav (real), the Ask AI button.
   * Data: active project p1 Range; system permission EditProjects.
   */
  it('keeps the Ask AI sidenav in the page and closes it, so the page takes its width back', async () => {
    const user = userEvent.setup();
    const { fixture } = await renderContainer([
      SystemPermission.EditProjects,
      SystemPermission.UseAI,
    ]);
    const sidenav = () =>
      (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(
        '.assistant-sidenav',
      );
    expect(sidenav()).not.toBeNull();
    expect(sidenav()?.classList).not.toContain('mat-drawer-opened');

    await user.click(screen.getByRole('button', { name: 'Ask AI' }));
    fixture.detectChanges();
    expect(sidenav()?.classList).toContain('mat-drawer-opened');

    await user.click(screen.getByRole('button', { name: 'Ask AI' }));
    fixture.detectChanges();
    expect(sidenav()?.classList).not.toContain('mat-drawer-opened');
    expect(sidenav()).not.toBeNull();
  });

  /**
   * Verifies: dragging the panel's edge sets its width within what the window allows, and the width is remembered.
   * Interacts with: the container's resize handlers, localStorage.
   * Data: widths below the minimum, in range and above 80% of the window.
   */
  it('resizes the Ask AI panel within limits and remembers the width', async () => {
    localStorage.removeItem('caster.askAiPanelWidth');
    const { fixture } = await renderContainer([
      SystemPermission.EditProjects,
      SystemPermission.UseAI,
    ]);
    const container = fixture.componentInstance;
    const max = Math.floor(window.innerWidth * 0.8);

    expect(container.assistantWidth()).toBe(440);
    container.assistantResizingFn({ rectangle: { width: 100 } });
    expect(container.assistantWidth()).toBe(320);
    container.assistantResizingFn({ rectangle: { width: 600 } });
    expect(container.assistantWidth()).toBe(Math.min(600, max));
    container.assistantResizingFn({ rectangle: { width: 100000 } });
    expect(container.assistantWidth()).toBe(max);

    container.assistantResizeEndFn({ rectangle: { width: 520 } });
    expect(localStorage.getItem('caster.askAiPanelWidth')).toBe(
      String(Math.min(520, max)),
    );
  });

  /**
   * Verifies: a user who may edit the project but lacks UseAI is not offered Ask AI.
   * Interacts with: PermissionService.canEditProject and hasPermission (real) over stubbed system permissions.
   * Data: active project p1 Range; system permission EditProjects without UseAI.
   */
  it('offers no Ask AI without UseAI', async () => {
    await renderContainer([SystemPermission.EditProjects]);

    expect(
      screen.queryByRole('button', { name: 'Ask AI' }),
    ).not.toBeInTheDocument();
  });

  /**
   * Verifies: a user who may only view the project is not offered Ask AI.
   * Interacts with: PermissionService.canEditProject (real) over stubbed system permissions.
   * Data: active project p1 Range; system permission ViewProjects only.
   */
  it('offers no Ask AI to a viewer', async () => {
    await renderContainer([SystemPermission.ViewProjects]);

    expect(
      screen.queryByRole('button', { name: 'Ask AI' }),
    ).not.toBeInTheDocument();
  });

  /**
   * Verifies: when the API revokes the active project's subscription, the page says so and goes home; a revoked other project changes nothing.
   * Interacts with: SignalRService.subscriptionsRevoked$ (stub Subject), MatSnackBar.open and Router.navigate (spies).
   * Data: active project p1 Range; p2 revoked, then p1 revoked.
   */
  it('leaves the project when access to it is revoked', async () => {
    const { fixture, revoked } = await renderContainer();
    const navigate = vi
      .spyOn(fixture.debugElement.injector.get(Router), 'navigate')
      .mockResolvedValue(true);
    const open = vi.spyOn(
      fixture.debugElement.injector.get(MatSnackBar),
      'open',
    );

    revoked.next([{ kind: 'Project', id: 'p2' }]);
    expect(navigate).not.toHaveBeenCalled();

    revoked.next([{ kind: 'Project', id: 'p1' }]);
    expect(open).toHaveBeenCalledWith(
      "You no longer have access to this project. Unsaved changes in it can't be saved.",
      'Dismiss',
      expect.anything(),
    );
    expect(navigate).toHaveBeenCalledWith(['/']);
  });

  /**
   * Verifies: once the project is revoked the page can leave even with unsaved edits, as the unsaved-changes prompt would only keep the user on a project they can't save to, and it doesn't join the project again.
   * Interacts with: canDeactivate() (the guard's question), SignalRService.subscriptionsRevoked$ (stub Subject) and joinProject (stub), real ProjectStore UI state.
   * Data: active project p1 Range with an open file tab whose content changed; then p1 revoked; then the sidebar toggled.
   */
  it('lets the page leave past unsaved edits once the project is revoked', async () => {
    const { fixture, revoked, signalR } = await renderContainer();
    const component = fixture.componentInstance;
    vi.spyOn(
      fixture.debugElement.injector.get(Router),
      'navigate',
    ).mockResolvedValue(true);
    const store = fixture.debugElement.injector.get(ProjectStore);
    store.ui.update('p1', {
      openTabs: [{ id: 'f1', type: ProjectObjectType.FILE, name: 'main.tf' }],
    } as Partial<ProjectUI>);
    vi.spyOn(component, 'isFileContentChanged').mockReturnValue(true);
    expect(component.canDeactivate()).toBe(false);

    revoked.next([{ kind: 'Project', id: 'p1' }]);
    signalR.joinProject.mockClear();
    store.ui.update('p1', { leftSidebarOpen: false } as Partial<ProjectUI>);
    await fixture.whenStable();

    expect(component.canDeactivate()).toBe(true);
    expect(signalR.joinProject).not.toHaveBeenCalled();
  });

  /**
   * Verifies: a page that closes before the hub connection has started doesn't join the project once it
   * has, so the user isn't shown as present in a project they have left.
   * Interacts with: SignalRService.startConnection (stub, still pending when the page closes), SignalRService.joinProject and leaveProject (stubs).
   * Data: active project p1 Range.
   */
  it('does not join the project when the page closes before the connection starts', async () => {
    let started!: () => void;
    const connectionStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const { fixture, signalR } = await renderContainer([], connectionStarted);

    fixture.destroy();
    started();
    await connectionStarted;
    await Promise.resolve();

    expect(signalR.leaveProject).toHaveBeenCalledWith('p1');
    expect(signalR.joinProject).not.toHaveBeenCalled();
  });
});
