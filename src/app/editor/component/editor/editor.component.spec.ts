// Copyright 2026 Carnegie Mellon University. All Rights Reserved.
// Released under a MIT (SEI)-style license. See LICENSE.md in the project root for license information.

import { describe, it, expect, vi } from 'vitest';
import { Component, forwardRef, input, output } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { By } from '@angular/platform-browser';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';
import { screen } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import { Observable, of, Subject, throwError } from 'rxjs';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { FileQuery } from 'src/app/files/state/file.query';
import {
  AiTerraformDraftDialogComponent,
  AiTerraformDraftDialogData,
} from '../ai-terraform-draft-dialog/ai-terraform-draft-dialog.component';
import { MatDividerModule } from '@angular/material/divider';
import { MatIconModule } from '@angular/material/icon';
import { MatSidenavModule } from '@angular/material/sidenav';
import { MatToolbarModule } from '@angular/material/toolbar';
import { MatTooltipModule } from '@angular/material/tooltip';
import {
  ComnSettingsService,
  CrucibleDialogService,
} from '@cmusei/crucible-common';
import { ResizableModule } from 'angular-resizable-element';
import { FileStore } from 'src/app/files/state/file.store';
import {
  FilesService,
  CreateSnippetCommand,
  FileVersion,
  ModelFile,
  Module,
  ModulesService,
  SystemPermission,
} from 'src/app/generated/caster-api';
import { permissionDataProviders } from 'src/app/test-utils/mock-permission-data.service';
import { ModuleStore } from 'src/app/modules/state/module.store';
import { ApiStub } from 'src/app/test-utils/api-stub';
import { dialogRefStub } from 'src/app/test-utils/dialog-refs';
import { renderComponent } from 'src/app/test-utils/render-component';
import {
  captureUnhandledRxErrors,
  flush,
} from 'src/app/test-utils/unhandled-rx-errors';
import { CurrentUserStore } from 'src/app/users/state/user.store';
import { EditorComponent } from './editor.component';
import { ModuleListComponent } from 'src/app/editor/component/module-list/module-list.component';
import { VersionListComponent } from 'src/app/editor/component/version-list/version-list.component';
import {
  EditorComponent as MonacoEditorComponent,
  DiffEditorComponent as MonacoDiffEditorComponent,
} from 'ngx-monaco-editor-v2';

@Component({
  selector: 'ngx-monaco-editor',
  template: '',
  providers: [
    {
      provide: NG_VALUE_ACCESSOR,
      useExisting: forwardRef(() => MonacoEditorStub),
      multi: true,
    },
  ],
})
class MonacoEditorStub implements ControlValueAccessor {
  readonly options = input<unknown>(undefined);
  readonly onInit = output<unknown>();
  onChange: (value: string) => void = () => {};
  writeValue(): void {}
  registerOnChange(fn: (value: string) => void): void {
    this.onChange = fn;
  }
  registerOnTouched(): void {}
}

@Component({
  selector: 'ngx-monaco-diff-editor',
  template: '',
})
class MonacoDiffEditorStub {
  readonly options = input<unknown>(undefined);
  readonly originalModel = input<unknown>(undefined);
  readonly modifiedModel = input<unknown>(undefined);
}

@Component({ selector: 'cas-module-list', template: '' })
class ModuleListStub {
  readonly modules = input<Module[]>(undefined);
  readonly selectedModule = input<Module>(undefined);
  readonly isEditing = input<boolean>(undefined);
  readonly getModule = output<{
    id: string;
    name: string;
  }>();
  readonly insertModule = output<unknown>();
}

@Component({ selector: 'cas-version-list', template: '' })
class VersionListStub {
  readonly fileId = input<string>(undefined);
  readonly selectedVersionId = input<string>(undefined);
  readonly getVersion = output<FileVersion>();
  readonly revertToVersion = output<unknown>();
}

interface Gates {
  canEdit?: boolean;
  canAdminLock?: boolean;
  canManage?: boolean;
  /** Whether the user holds UseAI; true unless a test says otherwise. */
  canUseAI?: boolean;
}

interface Sidebar {
  sidebarOpen?: boolean;
  sidebarView?: string;
}

async function renderEditor(
  gates: Gates,
  file: Partial<ModelFile> = {},
  sidebar: Sidebar = {},
  settings: Record<string, unknown> = {},
  aiFiles: ModelFile[] = undefined,
) {
  const modulesApi = {
    getModule: vi.fn<(id: string, projectId?: string) => Observable<Module>>(
      () => of({ id: 'm1', name: 'vm' }),
    ),
    createSnippet: vi.fn<
      (command?: CreateSnippetCommand) => Observable<string>
    >(() => of('module "web" {}')),
  } satisfies ApiStub<ModulesService>;
  const filesApi = {
    getFileVersions: vi.fn((_fileId: string) => of<FileVersion[]>([])),
    lockFile: vi.fn((id: string) => of<ModelFile>({ id, lockedById: 'u1' })),
    administrativelyLockFile: vi.fn((id: string) =>
      of<ModelFile>({ id, administrativelyLocked: true }),
    ),
    forceUnlockFile: vi.fn((id: string) => of<ModelFile>({ id })),
  } satisfies ApiStub<FilesService>;
  // canUseAI is a permission the stubbed PermissionService grants, not an input of the editor
  const { canUseAI, ...inputGates } = gates;
  const { dialogRef } = dialogRefStub<unknown, boolean>(true);
  const confirm = vi.fn(() => dialogRef);
  const aiDialog = dialogRefStub<unknown, ModelFile[]>(aiFiles);
  const openDialog = vi.fn(() => aiDialog.dialogRef);
  const view = await renderComponent(EditorComponent, {
    childStubs: [
      { replace: ModuleListComponent, with: ModuleListStub },
      { replace: VersionListComponent, with: VersionListStub },
      { replace: MonacoEditorComponent, with: MonacoEditorStub },
      { replace: MonacoDiffEditorComponent, with: MonacoDiffEditorStub },
    ],
    imports: [
      MatSidenavModule,
      MatToolbarModule,
      MatButtonModule,
      MatIconModule,
      MatTooltipModule,
      MatDividerModule,
      ResizableModule,
    ],
    providers: [
      { provide: FilesService, useValue: filesApi },
      { provide: ModulesService, useValue: modulesApi },
      {
        provide: CrucibleDialogService,
        useValue: { confirm } satisfies Pick<CrucibleDialogService, 'confirm'>,
      },
      {
        provide: ComnSettingsService,
        useValue: { settings: { Hotkeys: {}, ...settings } },
      },
      { provide: MatDialog, useValue: { open: openDialog } },
      ...permissionDataProviders({
        system: canUseAI === false ? [] : [SystemPermission.UseAI],
      }),
    ],
    inputs: {
      fileId: 'f1',
      projectId: 'p1',
      modules: [],
      sidebarOpen: false,
      sidebarView: '',
      breadcrumb: [],
      sidenavWidth: 300,
      canEdit: false,
      canAdminLock: false,
      canManage: false,
      ...inputGates,
      ...sidebar,
    },
  });
  TestBed.inject(CurrentUserStore).update({ id: 'u1', name: 'Ada' });
  const store = TestBed.inject(FileStore);
  store.set([
    {
      id: 'f1',
      name: 'main.tf',
      content: 'old',
      editorContent: 'new',
      administrativelyLocked: false,
      lockedById: null,
      ...file,
    },
  ]);
  store.ui.update('f1', { isSaved: false });
  view.fixture.detectChanges();
  return {
    ...view,
    filesApi,
    modulesApi,
    confirm,
    openDialog,
    user: userEvent.setup(),
  };
}

// Minimal Monaco: the EndOfLineSequence enum (with its reverse mapping) and
// the calls the editor makes on init and on lock changes.
function fakeMonaco() {
  const model = { setEOL: vi.fn() };
  const editor = {
    getModel: () => model,
    getDomNode: (): HTMLElement => null,
    onDidChangeModelContent: vi.fn(),
    onContextMenu: vi.fn(),
    updateOptions: vi.fn(),
    focus: vi.fn(),
    dispose: vi.fn(),
  };
  (window as any).monaco = {
    editor: {
      EndOfLineSequence: { LF: 0, CRLF: 1, 0: 'LF', 1: 'CRLF' },
      setModelLanguage: vi.fn(),
      setTheme: vi.fn(),
    },
    languages: { getLanguages: () => [] },
  };
  return { model, editor };
}

function monacoStub(fixture: { debugElement: any }): MonacoEditorStub {
  return fixture.debugElement.query(By.directive(MonacoEditorStub))
    .componentInstance;
}

describe('EditorComponent', () => {
  /**
   * Verifies: with canEdit, Save, Discard and Edit this file are enabled, and Edit this file locks the file for the user.
   * Interacts with: FilesService.lockFile (stub), real FileService, FileQuery and CurrentUserQuery.
   * Data: unlocked main.tf with unsaved changes; canEdit true.
   */
  it('lets an editor save, discard and lock the file when canEdit is true', async () => {
    const { filesApi, user } = await renderEditor({ canEdit: true });

    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeEnabled();
    expect(
      screen.getByRole('button', { name: 'Discard Changes' }),
    ).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Edit this file' }));

    expect(filesApi.lockFile).toHaveBeenCalledWith('f1');
  });

  /**
   * Verifies: without canEdit, Save, Discard and Edit this file are disabled even with unsaved changes.
   * Interacts with: the !canEdit bindings in the toolbar.
   * Data: unlocked main.tf with unsaved changes; near miss: canAdminLock and canManage true, canEdit false.
   */
  it('disables Save, Discard and Edit without canEdit', async () => {
    await renderEditor({ canEdit: false, canAdminLock: true, canManage: true });

    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Discard Changes' }),
    ).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Edit this file' }),
    ).toBeDisabled();
  });

  /**
   * Verifies: with canAdminLock the administrative lock button is enabled and locks the file.
   * Interacts with: FilesService.administrativelyLockFile (stub).
   * Data: main.tf not administratively locked; canAdminLock true.
   */
  it('administratively locks the file with canAdminLock', async () => {
    const { filesApi, user } = await renderEditor({ canAdminLock: true });

    await user.click(
      screen.getByRole('button', { name: 'Administratively Lock File' }),
    );

    expect(filesApi.administrativelyLockFile).toHaveBeenCalledWith('f1');
  });

  /**
   * Verifies: without canAdminLock the administrative lock button is disabled, also for a user who can edit and manage.
   * Interacts with: the [disabled]="!canAdminLock" binding.
   * Data: main.tf not administratively locked; near miss: canEdit and canManage true, canAdminLock false.
   */
  it('disables the administrative lock without canAdminLock', async () => {
    await renderEditor({ canEdit: true, canManage: true, canAdminLock: false });

    expect(
      screen.getByRole('button', { name: 'Administratively Lock File' }),
    ).toBeDisabled();
  });

  /**
   * Verifies: with canManage, a file another user is editing offers Force release, which confirms and force-unlocks it.
   * Interacts with: CrucibleDialogService.confirm (stub answering true), FilesService.forceUnlockFile (stub).
   * Data: main.tf locked by Grace (u2); canManage true.
   */
  it('force-releases a file locked by another user with canManage', async () => {
    const { filesApi, confirm, user } = await renderEditor(
      { canManage: true },
      { lockedById: 'u2', lockedByName: 'Grace' },
    );

    await user.click(
      screen.getByRole('button', { name: 'Force release the file from Grace' }),
    );

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(filesApi.forceUnlockFile).toHaveBeenCalledWith('f1');
  });

  /**
   * Verifies: without canManage, a file another user is editing only says who is editing it, and clicking does nothing.
   * Interacts with: the canManage check in the lock button's label and click handler.
   * Data: main.tf locked by Grace (u2); near miss: canEdit and canAdminLock true, canManage false.
   */
  it('hides Force release without canManage', async () => {
    const { filesApi, confirm, user } = await renderEditor(
      { canEdit: true, canAdminLock: true, canManage: false },
      { lockedById: 'u2', lockedByName: 'Grace' },
    );

    expect(
      screen.queryByRole('button', { name: /Force release/ }),
    ).not.toBeInTheDocument();
    await user.click(
      screen.getByRole('button', {
        name: 'This file is being edited by Grace',
      }),
    );
    expect(confirm).not.toHaveBeenCalled();
    expect(filesApi.forceUnlockFile).not.toHaveBeenCalled();
  });

  /**
   * Verifies: the modules sidebar tells the module list whether the current user is editing the file, so Insert follows the file's lock.
   * Interacts with: real FileQuery.isEditing and CurrentUserQuery, the module-list stub's isEditing input.
   * Data: one render per row: main.tf locked by the current user u1, or unlocked; modules sidebar open; canEdit true.
   */
  it.each([
    { lockedBy: 'u1', isEditing: true },
    { lockedBy: null, isEditing: false },
  ])(
    'passes isEditing $isEditing to the module list for a file locked by $lockedBy',
    async ({ lockedBy, isEditing }) => {
      const { fixture } = await renderEditor(
        { canEdit: true },
        { lockedById: lockedBy },
        { sidebarOpen: true, sidebarView: 'modules' },
      );

      const moduleList: ModuleListStub = fixture.debugElement.query(
        By.directive(ModuleListStub),
      ).componentInstance;
      expect(moduleList.isEditing()).toBe(isEditing);
    },
  );

  /**
   * Verifies: Monaco reporting its line-ending-normalized copy of an unedited file (as it does on load) leaves the file saved.
   * Interacts with: the ngModelChange handler, real FileService.updateEditorContent and FileQuery.
   * Data: one render per row: stored content with mixed, CRLF or bare-CR endings; Monaco reports the same lines with other endings.
   */
  it.each([
    { stored: 'a\r\nb\nc', reported: 'a\r\nb\r\nc' },
    { stored: 'a\r\nb', reported: 'a\nb' },
    { stored: 'a\rb', reported: 'a\nb' },
  ])(
    'keeps the file saved when only line endings differ ($stored)',
    async ({ stored, reported }) => {
      const { fixture } = await renderEditor(
        { canEdit: true },
        { content: stored, editorContent: stored },
      );
      const store = TestBed.inject(FileStore);
      store.ui.update('f1', { isSaved: true });

      monacoStub(fixture).onChange(reported);
      fixture.detectChanges();

      expect(store.getValue().entities.f1.editorContent).toBe(stored);
      expect(store.ui.getValue().entities.f1.isSaved).toBe(true);
      expect(
        screen.getByRole('button', { name: 'Save Changes' }),
      ).toBeDisabled();
    },
  );

  /**
   * Verifies: a real edit still marks the file unsaved and keeps the edited text.
   * Interacts with: the ngModelChange handler, real FileService.updateEditorContent.
   * Data: stored 'a\r\nb'; near miss of the row above: Monaco reports 'a\nb2', a changed line.
   */
  it('marks the file unsaved on a real edit', async () => {
    const { fixture } = await renderEditor(
      { canEdit: true },
      { content: 'a\r\nb', editorContent: 'a\r\nb' },
    );
    const store = TestBed.inject(FileStore);
    store.ui.update('f1', { isSaved: true });

    monacoStub(fixture).onChange('a\nb2');
    fixture.detectChanges();

    expect(store.getValue().entities.f1.editorContent).toBe('a\nb2');
    expect(store.ui.getValue().entities.f1.isSaved).toBe(false);
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeEnabled();
  });

  /**
   * Verifies: locking the file for editing sets the Monaco model's line ending from EditorLineEnding (LF when unset), and an unknown value keeps the file's own.
   * Interacts with: editorInit, updateEditorOptions, a fake Monaco model's setEOL.
   * Data: one render per row: EditorLineEnding unset, 'LF', 'CRLF', 'Keep' or '0' (an enum reverse-mapping key); main.tf unlocked, then locked by the current user u1.
   */
  it.each([
    { setting: undefined, eol: 0 },
    { setting: 'LF', eol: 0 },
    { setting: 'CRLF', eol: 1 },
    { setting: 'Keep', eol: null },
    { setting: '0', eol: null },
  ])(
    'applies EditorLineEnding $setting when the file is unlocked for editing',
    async ({ setting, eol }) => {
      const { model, editor } = fakeMonaco();
      try {
        const { fixture } = await renderEditor(
          { canEdit: true },
          {},
          {},
          setting === undefined ? {} : { EditorLineEnding: setting },
        );
        monacoStub(fixture).onInit.emit(editor);
        expect(model.setEOL).not.toHaveBeenCalled();

        TestBed.inject(FileStore).update('f1', { lockedById: 'u1' });

        if (eol === null) {
          expect(model.setEOL).not.toHaveBeenCalled();
        } else {
          expect(model.setEOL).toHaveBeenCalledWith(eol);
        }
      } finally {
        delete (window as any).monaco;
      }
    },
  );

  /**
   * Verifies: while the editor is open, a clipboard read the browser refuses (Monaco's right-click Paste) says why in a snack bar that stays open until dismissed, and still fails as before; destroying the editor restores the browser's readText.
   * Interacts with: editorInit, navigator.clipboard.readText (refuses), MatSnackBar.open (spy).
   * Data: main.tf locked by the current user u1; clipboard read refused.
   */
  it('explains a clipboard read the browser refuses, and stops watching on destroy', async () => {
    const { editor } = fakeMonaco();
    const refuse = () =>
      Promise.reject(
        new DOMException('Read permission denied.', 'NotAllowedError'),
      );
    const fakeClipboard = { readText: refuse };
    const { fixture } = await renderEditor(
      { canEdit: true },
      { lockedById: 'u1' },
    );
    // After rendering, which installs its own clipboard stub.
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: fakeClipboard,
    });
    try {
      const open = vi.spyOn(TestBed.inject(MatSnackBar), 'open');
      monacoStub(fixture).onInit.emit(editor);
      // The right-click menu opens, then Paste is chosen.
      const [[menuOpened]] = editor.onContextMenu.mock.calls as [[() => void]];
      menuOpened();

      await expect(navigator.clipboard.readText()).rejects.toMatchObject({
        name: 'NotAllowedError',
      });
      expect(open).toHaveBeenCalledWith(
        expect.stringContaining('Ctrl+V (⌘V on a Mac)'),
        'Dismiss',
        { duration: 0 },
      );

      fixture.destroy();
      expect(fakeClipboard.readText).toBe(refuse);
    } finally {
      if (clipboard) {
        Object.defineProperty(navigator, 'clipboard', clipboard);
      } else {
        delete (navigator as { clipboard?: unknown }).clipboard;
      }
      delete (window as { monaco?: unknown }).monaco;
    }
  });

  /**
   * Verifies: a clipboard read with no right-click menu behind it (Monaco resolving $CLIPBOARD) shows nothing.
   * Interacts with: editorInit, navigator.clipboard.readText (refuses), MatSnackBar.open (spy).
   * Data: main.tf locked by u1; read refused with no menu opened.
   */
  it('stays quiet for clipboard reads that are not a menu Paste', async () => {
    const { editor } = fakeMonaco();
    const refuse = () =>
      Promise.reject(
        new DOMException('Read permission denied.', 'NotAllowedError'),
      );
    const { fixture } = await renderEditor(
      { canEdit: true },
      { lockedById: 'u1' },
    );
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { readText: refuse },
    });
    try {
      const open = vi.spyOn(TestBed.inject(MatSnackBar), 'open');
      monacoStub(fixture).onInit.emit(editor);

      await navigator.clipboard.readText().catch(() => undefined);

      expect(open).not.toHaveBeenCalled();
      fixture.destroy();
    } finally {
      if (clipboard) {
        Object.defineProperty(navigator, 'clipboard', clipboard);
      } else {
        delete (navigator as { clipboard?: unknown }).clipboard;
      }
      delete (window as { monaco?: unknown }).monaco;
    }
  });

  /**
   * Verifies: if the paste watch cannot be set up, the editor still gets its language and line ending.
   * Interacts with: editorInit; the editor's onContextMenu throws.
   * Data: main.tf locked by u1; CRLF/LF default.
   */
  it('finishes editor setup when the paste watch fails', async () => {
    const { model, editor } = fakeMonaco();
    editor.onContextMenu.mockImplementation(() => {
      throw new Error('no context menu');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { fixture } = await renderEditor(
      { canEdit: true },
      { lockedById: 'u1' },
    );
    try {
      monacoStub(fixture).onInit.emit(editor);

      expect(warn).toHaveBeenCalledWith(
        'Paste message setup failed:',
        expect.any(Error),
      );
      const { monaco } = window as unknown as {
        monaco: { editor: { setModelLanguage: unknown } };
      };
      expect(monaco.editor.setModelLanguage).toHaveBeenCalled();
      expect(model.setEOL).toHaveBeenCalledWith(0);
    } finally {
      warn.mockRestore();
      delete (window as { monaco?: unknown }).monaco;
    }
  });

  /**
   * Verifies: when Monaco replaces the content of a file the user is editing (setValue, a flush), the LF line ending is applied again; a flush while read-only is left alone.
   * Interacts with: the onDidChangeModelContent listener registered in editorInit.
   * Data: main.tf locked by the current user u1 when the editor is created; flush event, then a non-flush edit event.
   */
  it('reapplies LF after Monaco replaces the content of a file being edited', async () => {
    const { model, editor } = fakeMonaco();
    try {
      const { fixture } = await renderEditor(
        { canEdit: true },
        { lockedById: 'u1' },
      );
      monacoStub(fixture).onInit.emit(editor);
      const listener = editor.onDidChangeModelContent.mock.calls[0][0];
      model.setEOL.mockClear();

      listener({ isFlush: false });
      expect(model.setEOL).not.toHaveBeenCalled();
      listener({ isFlush: true });
      expect(model.setEOL).toHaveBeenCalledWith(0);
    } finally {
      delete (window as { monaco?: unknown }).monaco;
    }
  });

  /**
   * Verifies: a saved directory file offers Edit with AI, which opens the draft dialog for that file, and the
   * saved files' content reaches the open editor.
   * Interacts with: MatDialog.open (stub), FileService.fileUpdated, FileQuery.
   * Data: main.tf (f1) in dir-1 with no unsaved edits; the dialog saves "module kali".
   */
  it('edits a saved directory file with AI', async () => {
    const { openDialog, user } = await renderEditor(
      { canEdit: true },
      { directoryId: 'dir-1', content: 'old', editorContent: 'old' },
      {},
      {},
      [
        {
          id: 'f1',
          name: 'main.tf',
          directoryId: 'dir-1',
          content: 'module "kali" {}',
          editorContent: 'module "kali" {}',
        },
      ],
    );

    await user.click(
      screen.getByRole('button', { name: 'Edit this file with AI' }),
    );

    const [component, config] = openDialog.mock.calls[0] as unknown as [
      unknown,
      { data: AiTerraformDraftDialogData },
    ];
    expect(component).toBe(AiTerraformDraftDialogComponent);
    expect(config.data).toMatchObject({
      directoryId: 'dir-1',
      fileId: 'f1',
      fileName: 'main.tf',
    });
    expect(TestBed.inject(FileQuery).getEntity('f1').content).toBe(
      'module "kali" {}',
    );
  });

  /**
   * Verifies: Edit with AI waits for unsaved edits to be saved or discarded, so the draft never overwrites them.
   * Interacts with: the editorContent !== content binding.
   * Data: main.tf with unsaved edits ("old" saved, "new" in the editor); canEdit true.
   */
  it('disables Edit with AI while the file has unsaved edits', async () => {
    await renderEditor({ canEdit: true });

    expect(
      screen.getByRole('button', { name: 'Edit this file with AI' }),
    ).toBeDisabled();
  });

  /**
   * Verifies: a workspace's own file gets no Edit with AI; the draft writes the directory's files.
   * Interacts with: the !file.workspaceId condition.
   * Data: main.tf in workspace ws-1; canEdit true.
   */
  it('offers no Edit with AI for a workspace file', async () => {
    await renderEditor(
      { canEdit: true },
      { workspaceId: 'ws-1', content: 'old', editorContent: 'old' },
    );

    expect(
      screen.queryByRole('button', { name: 'Edit this file with AI' }),
    ).not.toBeInTheDocument();
  });

  /**
   * Verifies: a designer who may edit the file but lacks UseAI gets no Edit with AI.
   * Interacts with: PermissionService.hasPermission (real) over stubbed system permissions.
   * Data: a saved directory file; canEdit true, no UseAI.
   */
  it('offers no Edit with AI without UseAI', async () => {
    await renderEditor(
      { canEdit: true, canUseAI: false },
      { content: 'old', editorContent: 'old' },
    );

    expect(
      screen.queryByRole('button', { name: 'Edit this file with AI' }),
    ).not.toBeInTheDocument();
  });

  /**
   * Verifies: a designer who may not edit the file gets no Edit with AI.
   * Interacts with: the canEdit() condition.
   * Data: a saved directory file; canEdit false.
   */
  it('offers no Edit with AI without canEdit', async () => {
    await renderEditor(
      { canEdit: false },
      { content: 'old', editorContent: 'old' },
    );

    expect(
      screen.queryByRole('button', { name: 'Edit this file with AI' }),
    ).not.toBeInTheDocument();
  });

  /**
   * Verifies: picking a module in the sidebar and inserting it both name the file's project, so the API applies what that project may use and a project member needs no ViewModules.
   * Interacts with: the module-list stub's outputs, ModulesService.getModule and createSnippet (stubs), real ModuleService.
   * Data: main.tf of project p1; module m1, version v1.
   */
  it("looks up and inserts a module for the file's project", async () => {
    const { fixture, modulesApi } = await renderEditor(
      { canEdit: true },
      {},
      { sidebarOpen: true, sidebarView: 'modules' },
    );
    const moduleList = fixture.debugElement.query(By.directive(ModuleListStub))
      .componentInstance as ModuleListStub;

    moduleList.getModule.emit({ id: 'm1', name: 'vm' });
    moduleList.insertModule.emit({ versionId: 'v1', moduleName: 'web' });

    expect(modulesApi.getModule).toHaveBeenCalledWith('m1', 'p1');
    expect(modulesApi.createSnippet).toHaveBeenCalledWith({
      versionId: 'v1',
      moduleName: 'web',
      projectId: 'p1',
    });
  });

  /**
   * Verifies: the insert dialog's module comes from the lookup for the project: a refused one selects nothing though the store holds the module, and an answer for an earlier pick does not replace a later one.
   * Interacts with: ModulesService.getModule (stub), the real ModuleStore, the module-list stub's selectedModule input.
   * Data: m1 cached with versions and refused; then m2, answered after m3 was picked.
   */
  it('selects a module only from its own lookup', async () => {
    const error = new Error('not found');
    const errors = captureUnhandledRxErrors();
    const { fixture, modulesApi } = await renderEditor(
      { canEdit: true },
      {},
      { sidebarOpen: true, sidebarView: 'modules' },
    );
    TestBed.inject(ModuleStore).set([
      { id: 'm1', name: 'vm', versions: [{ id: 'v1', name: '1.0.0' }] },
    ]);
    const moduleList = fixture.debugElement.query(By.directive(ModuleListStub))
      .componentInstance as ModuleListStub;

    modulesApi.getModule.mockReturnValueOnce(throwError(() => error));
    moduleList.getModule.emit({ id: 'm1', name: 'vm' });
    await flush();
    fixture.detectChanges();
    expect(errors).toEqual([error]);
    expect(moduleList.selectedModule()).toBeUndefined();

    const late = new Subject<Module>();
    modulesApi.getModule
      .mockReturnValueOnce(late)
      .mockReturnValueOnce(of({ id: 'm3', name: 'three' }));
    moduleList.getModule.emit({ id: 'm2', name: 'two' });
    moduleList.getModule.emit({ id: 'm3', name: 'three' });
    late.next({ id: 'm2', name: 'two' });
    fixture.detectChanges();
    expect(moduleList.selectedModule()?.id).toBe('m3');
  });

  /**
   * Verifies: closing the editor cancels a module lookup still in progress.
   * Interacts with: ModulesService.getModule (Subject stub).
   * Data: m1 picked and not answered.
   */
  it('cancels a pending module lookup when it closes', async () => {
    const { fixture, modulesApi } = await renderEditor(
      { canEdit: true },
      {},
      { sidebarOpen: true, sidebarView: 'modules' },
    );
    const pending = new Subject<Module>();
    modulesApi.getModule.mockReturnValueOnce(pending);
    (
      fixture.debugElement.query(By.directive(ModuleListStub))
        .componentInstance as ModuleListStub
    ).getModule.emit({ id: 'm1', name: 'vm' });
    expect(pending.observed).toBe(true);

    fixture.destroy();

    expect(pending.observed).toBe(false);
  });
});
