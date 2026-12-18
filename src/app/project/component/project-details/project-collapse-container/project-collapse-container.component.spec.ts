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

@Component({
  selector: 'cas-project-navigation',
  template: '',
})
class ProjectNavigationStub {}

@Component({ selector: 'cas-topbar', template: '' })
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
