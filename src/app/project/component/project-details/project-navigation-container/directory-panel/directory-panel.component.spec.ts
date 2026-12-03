// Copyright 2026 Carnegie Mellon University. All Rights Reserved.
// Released under a MIT (SEI)-style license. See LICENSE.md in the project root for license information.

import { describe, it, expect, vi } from 'vitest';
import { Provider } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { fireEvent, screen } from '@testing-library/angular';
import { MatBadgeModule } from '@angular/material/badge';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatDividerModule } from '@angular/material/divider';
import { MatExpansionModule } from '@angular/material/expansion';
import { MatIconModule } from '@angular/material/icon';
import { MatListModule } from '@angular/material/list';
import { MatMenuModule } from '@angular/material/menu';
import { MatTooltipModule } from '@angular/material/tooltip';
import { CrucibleDialogService } from '@cmusei/crucible-common';
import { DirectoryStore } from 'src/app/directories/state/directory.store';
import { FileStore } from 'src/app/files/state/file.store';
import { FileService } from 'src/app/files/state/file.service';
import { AiTerraformDraftDialogComponent } from 'src/app/editor/component/ai-terraform-draft-dialog/ai-terraform-draft-dialog.component';
import {
  Directory,
  ModelFile,
  ProjectPermission,
  SystemPermission,
} from 'src/app/generated/caster-api';
import { FilesFilterPipe } from 'src/app/project/pipes/files-filter-pipe';
import {
  PermissionGrants,
  permissionDataProviders,
} from 'src/app/test-utils/mock-permission-data.service';
import { dialogRefStub } from 'src/app/test-utils/dialog-refs';
import { renderComponent } from 'src/app/test-utils/render-component';
import { DirectoryPanelComponent } from './directory-panel.component';

const directory: Directory = {
  id: 'dir1',
  name: 'network',
  projectId: 'p1',
  parentId: null,
};

async function renderPanel(
  grants: PermissionGrants,
  providers: Provider[] = [],
) {
  const view = await renderComponent(DirectoryPanelComponent, {
    imports: [
      FilesFilterPipe,
      MatExpansionModule,
      MatListModule,
      MatBadgeModule,
      MatIconModule,
      MatMenuModule,
      MatTooltipModule,
      MatDividerModule,
      MatButtonModule,
      MatDialogModule,
    ],
    providers: [...permissionDataProviders(grants), ...providers],
    inputs: { parentDirectory: directory },
  });
  TestBed.inject(DirectoryStore).set([directory]);
  TestBed.inject(FileStore).set([
    {
      id: 'f1',
      name: 'main.tf',
      directoryId: 'dir1',
      workspaceId: null,
      lockedById: null,
    },
  ]);
  view.fixture.detectChanges();
  return view;
}

const addLinks = ['Add File', 'Add Workspace', 'Add Directory', 'Add Design'];

describe('DirectoryPanelComponent', () => {
  /**
   * Verifies: the panel lists the directory's files, and with an EditProject claim offers every Add link.
   * Interacts with: PermissionService.canEditProject (real), real DirectoryQuery and FileQuery.
   * Data: directory network with file main.tf in project p1; an EditProject claim on p1.
   */
  it('offers the Add links with an EditProject claim', async () => {
    await renderPanel({
      projects: [
        { projectId: 'p1', permissions: [ProjectPermission.EditProject] },
      ],
    });

    expect(screen.getByText('main.tf')).toBeInTheDocument();
    for (const link of addLinks) {
      expect(screen.getByText(link)).toBeInTheDocument();
    }
  });

  /**
   * Verifies: each Add link opens the name dialog titled with its own label ("Add File", "Add Workspace", "Add Directory", "Add Design").
   * Interacts with: the real MatDialog and NameDialogComponent.
   * Data: directory network in project p1; an EditProject claim on p1.
   */
  it.each(addLinks)('titles the %s dialog with its label', async (link) => {
    await renderPanel({
      projects: [
        { projectId: 'p1', permissions: [ProjectPermission.EditProject] },
      ],
    });

    fireEvent.click(screen.getByText(link));

    expect(
      await screen.findByRole('heading', { name: link }),
    ).toBeInTheDocument();
  });

  /**
   * Verifies: deleting a directory, file or design asks "Delete <Type>" / "Are you sure that you want to delete <name>?" with a Delete button.
   * Interacts with: CrucibleDialogService.confirm (stub answering false), real DirectoryQuery and WorkspaceQuery (no workspaces).
   * Data: directory network, file main.tf, design web; an EditProject claim on p1.
   */
  it.each([
    [
      'Directory',
      'network',
      (c: DirectoryPanelComponent) => c.deleteDirectory(directory),
    ],
    [
      'File',
      'main.tf',
      (c: DirectoryPanelComponent) =>
        c.deleteFile({ id: 'f1', name: 'main.tf', directoryId: 'dir1' }),
    ],
    [
      'Design',
      'web',
      (c: DirectoryPanelComponent) =>
        c.deleteDesign({ id: 'des1', name: 'web', directoryId: 'dir1' }),
    ],
  ] as const)(
    'confirms a %s delete with the standard wording',
    async (type, name, remove) => {
      const { dialogRef } = dialogRefStub<unknown, boolean>(false);
      const confirm = vi.fn(() => dialogRef);
      const view = await renderPanel(
        {
          projects: [
            { projectId: 'p1', permissions: [ProjectPermission.EditProject] },
          ],
        },
        [
          {
            provide: CrucibleDialogService,
            useValue: { confirm } satisfies Pick<
              CrucibleDialogService,
              'confirm'
            >,
          },
        ],
      );

      remove(view.fixture.componentInstance);

      expect(confirm).toHaveBeenCalledWith({
        title: `Delete ${type}`,
        message: `Are you sure that you want to delete ${name}?`,
        confirmText: 'Delete',
      });
    },
  );

  /**
   * Verifies: with an EditProject claim the panel offers Draft Terraform with AI, which opens the draft dialog for this directory and passes the saved files on to the open editors.
   * Interacts with: MatDialog.open (spy), FileService.fileUpdated (spy).
   * Data: directory network (dir1) in project p1; the dialog closes with main.tf saved.
   */
  it('drafts Terraform for the directory with AI', async () => {
    await renderPanel({
      system: [SystemPermission.UseAi],
      projects: [
        { projectId: 'p1', permissions: [ProjectPermission.EditProject] },
      ],
    });
    const saved: ModelFile[] = [
      { id: 'f1', name: 'main.tf', content: 'module "kali" {}' },
    ];
    const { dialogRef } = dialogRefStub<unknown, ModelFile[]>(saved);
    const open = vi
      .spyOn(TestBed.inject(MatDialog), 'open')
      .mockReturnValue(dialogRef);
    const fileUpdated = vi
      .spyOn(TestBed.inject(FileService), 'fileUpdated')
      .mockImplementation(() => undefined);

    fireEvent.click(screen.getByText('Draft Terraform with AI'));

    expect(open).toHaveBeenCalledWith(
      AiTerraformDraftDialogComponent,
      expect.objectContaining({
        data: { directoryId: 'dir1', directoryName: 'network' },
      }),
    );
    expect(fileUpdated).toHaveBeenCalledWith(saved[0]);
  });

  /**
   * Verifies: a user who may edit the project but lacks UseAi is offered no AI drafting.
   * Interacts with: PermissionService.hasPermission and canEditProject (real).
   * Data: directory network (dir1) in project p1; an EditProject claim on p1 and no system permissions.
   */
  it('offers no AI drafting without UseAi', async () => {
    await renderPanel({
      projects: [
        { projectId: 'p1', permissions: [ProjectPermission.EditProject] },
      ],
    });

    expect(
      screen.queryByText('Draft Terraform with AI'),
    ).not.toBeInTheDocument();
    expect(screen.queryByText('Draft Design with AI')).not.toBeInTheDocument();
  });

  /**
   * Verifies: without EditProjects or an EditProject claim on this project no Add link renders.
   * Interacts with: PermissionService.canEditProject (real).
   * Data: near misses: ViewProject and ManageProject on p1, EditProject on p9.
   */
  it('hides the Add links without edit rights on the project', async () => {
    await renderPanel({
      projects: [
        {
          projectId: 'p1',
          permissions: [
            ProjectPermission.ViewProject,
            ProjectPermission.ManageProject,
          ],
        },
        { projectId: 'p9', permissions: [ProjectPermission.EditProject] },
      ],
    });

    expect(screen.getByText('main.tf')).toBeInTheDocument();
    for (const link of addLinks) {
      expect(screen.queryByText(link)).not.toBeInTheDocument();
    }
  });

  /**
   * Verifies: the directory's context menu enables Edit and Delete with EditProjects and disables them without it, while Export and Import stay enabled for both (current behavior for Import).
   * Interacts with: onContextMenu() and the [disabled]="!(canEdit$ | async)" menu items; PermissionService (real).
   * Data: right-click on the directory header; EditProjects, then (near miss) ViewProjects.
   */
  it.each([
    {
      label: 'EditProjects',
      system: [SystemPermission.EditProjects],
      disabled: false,
    },
    {
      label: 'ViewProjects',
      system: [SystemPermission.ViewProjects],
      disabled: true,
    },
  ])(
    'sets the context menu Edit and Delete disabled to $disabled with $label',
    async ({ system, disabled }) => {
      await renderPanel({ system });

      fireEvent.contextMenu(screen.getByText('network'));

      const edit = await screen.findByRole('menuitem', { name: 'Edit' });
      const del = screen.getByRole('menuitem', { name: 'Delete' });
      expect(edit.hasAttribute('disabled')).toBe(disabled);
      expect(del.hasAttribute('disabled')).toBe(disabled);
      expect(screen.getByRole('menuitem', { name: 'Export' })).toBeEnabled();
      // Current behavior; see agent-docs/ui-test-bugs/caster.ui.md.
      expect(screen.getByRole('menuitem', { name: 'Import' })).toBeEnabled();
    },
  );
});
