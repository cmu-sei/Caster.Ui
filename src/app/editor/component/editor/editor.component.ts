// Copyright 2021 Carnegie Mellon University. All Rights Reserved.
// Released under a MIT (SEI)-style license. See LICENSE.md in the project root for license information.

import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  Input,
  OnChanges,
  OnDestroy,
  OnInit,
  SimpleChanges,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { MatButtonToggleGroup } from '@angular/material/button-toggle';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Theme } from '@cmusei/crucible-common';
import { firstValueFrom, Observable, Subject, Subscription } from 'rxjs';
import { filter, switchMap, take, takeUntil, tap } from 'rxjs/operators';
import {
  FileVersionQuery,
  FileVersionService,
} from 'src/app/fileVersions/state';
import {
  FileVersion,
  ModelFile,
  Module,
  SystemPermission,
} from 'src/app/generated/caster-api';
import { PermissionService } from 'src/app/permissions/permission.service';
import { Breadcrumb } from 'src/app/project/state';
import { CrucibleDialogService } from '@cmusei/crucible-common';
import { MatDialog } from '@angular/material/dialog';
import { DirectoryQuery } from 'src/app/directories/state/directory.query';
import {
  AiTerraformDraftDialogComponent,
  AiTerraformDraftDialogData,
} from '../ai-terraform-draft-dialog/ai-terraform-draft-dialog.component';
import { CurrentUserQuery } from 'src/app/users/state';
import { MenuPasteWatch, watchMenuPaste } from '../../editor-menu-paste';
import { FileQuery, FileService, isSameContent } from '../../../files/state';
import { ModuleService } from '../../../modules/state';
import { ComnSettingsService } from '@cmusei/crucible-common';
import {
  MatSidenavContainer,
  MatSidenav,
  MatSidenavContent,
} from '@angular/material/sidenav';
import {
  ResizableDirective,
  ResizeHandleDirective,
} from 'angular-resizable-element';
import { MatIconButton } from '@angular/material/button';
import { MatTooltip } from '@angular/material/tooltip';
import { MatIcon } from '@angular/material/icon';
import { ModuleListComponent } from '../module-list/module-list.component';
import { VersionListComponent } from '../version-list/version-list.component';
import { MatToolbar, MatToolbarRow } from '@angular/material/toolbar';
import { CrucibleHotkeyDirective } from '../../../shared/directives/crucible-hotkey.directive';
import { MatDivider } from '@angular/material/list';
import {
  EditorComponent as EditorComponent_1,
  DiffEditorComponent,
} from 'ngx-monaco-editor-v2';
import { FormsModule } from '@angular/forms';
import { AsyncPipe, DatePipe } from '@angular/common';

const SIDEBAR_MIN_WIDTH = 300;

@Component({
  selector: 'cas-editor',
  templateUrl: './editor.component.html',
  styleUrls: ['./editor.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatSidenavContainer,
    MatSidenav,
    ResizableDirective,
    ResizeHandleDirective,
    MatIconButton,
    MatTooltip,
    MatIcon,
    ModuleListComponent,
    VersionListComponent,
    MatSidenavContent,
    MatToolbar,
    MatToolbarRow,
    CrucibleHotkeyDirective,
    MatDivider,
    EditorComponent_1,
    FormsModule,
    DiffEditorComponent,
    AsyncPipe,
    DatePipe,
  ],
})
export class EditorComponent implements OnInit, OnChanges, OnDestroy {
  private moduleService = inject(ModuleService);
  private fileQuery = inject(FileQuery);
  private fileService = inject(FileService);
  private dialog = inject(MatDialog);
  private permissionService = inject(PermissionService);
  /** Editing with AI costs money and sends the file to an outside model, so it is a permission of its own. */
  readonly canUseAI$ = this.permissionService.hasPermission(
    SystemPermission.UseAI,
  );
  private directoryQuery = inject(DirectoryQuery);
  private fileVersionService = inject(FileVersionService);
  private fileVersionQuery = inject(FileVersionQuery);
  private currentUserQuery = inject(CurrentUserQuery);
  private changeDetectorRef = inject(ChangeDetectorRef);
  private confirmService = inject(CrucibleDialogService);
  private settingsService = inject(ComnSettingsService);
  private snackBar = inject(MatSnackBar);

  readonly fileId = input<string>(undefined);
  /** The project of the file, for the Modules it may use. */
  readonly projectId = input<string>(undefined);
  readonly modules = input<Module[]>(undefined);
  @Input() sidebarOpen: boolean;
  @Input() sidebarView: string;
  readonly breadcrumb = input<Breadcrumb[]>(undefined);
  @Input() sidenavWidth: number;
  readonly canEdit = input<boolean>(undefined);
  readonly canAdminLock = input<boolean>(undefined);
  readonly canManage = input<boolean>(undefined);
  readonly sidebarChanged = output<boolean>();
  readonly sidebarViewChanged = output<string>();
  readonly codeChanged = output<string>();
  readonly sidenavWidthChanged = output<number>();
  readonly sidenav = viewChild('sidenav', { read: ElementRef });
  readonly sidebar = viewChild<MatButtonToggleGroup>('sidebar');
  public ngxEditor: any;
  public selectedVersionForDiff: FileVersion;
  public file: ModelFile;
  public code: string;
  public codeTheme: Theme;
  public editorOptions = {
    theme: 'vs-light',
    language: 'plaintext',
    automaticLayout: true,
    readOnly: true,
    scrollBeyondLastLine: false,
  };
  /** The module picked in the sidebar, once its lookup for the project succeeded. */
  readonly selectedModule = signal<Module>(undefined);
  private moduleLookup: Subscription;
  public filename = '';
  public currentUserId: string;
  public isEditing = false;
  public isSaved$: Observable<boolean>;

  private unsubscribe$ = new Subject();
  private keydownListener: ((e: KeyboardEvent) => void) | null = null;
  private captureKeydownListener: ((e: KeyboardEvent) => void) | null = null;
  private editorDomNode: HTMLElement | null = null;
  private menuPaste: MenuPasteWatch | null = null;
  public breadcrumbString = '';

  ngOnInit(): void {
    this.selectedVersionForDiff = undefined;

    this.currentUserQuery
      .select()
      .pipe(takeUntil(this.unsubscribe$))
      .subscribe((user) => {
        this.currentUserId = user.id;
        this.updateEditorOptions(this.file);
      });

    this.currentUserQuery.userTheme$
      .pipe(takeUntil(this.unsubscribe$))
      .subscribe((theme) => {
        this.codeTheme = theme;
        this.updateEditorOptions(null);
        this.changeDetectorRef.markForCheck();
      });

    this.fileQuery
      .selectEntity(this.fileId())
      .pipe(
        tap((f) => {
          if (f) {
            this.filename = f.name;
            this.updateModelLanguage();
            this.code = f.editorContent;

            if (!this.file || f.lockedById !== this.file.lockedById) {
              this.updateEditorOptions(f);
            }
          } else {
            this.filename = '';
            this.code = '';
          }

          this.file = f;
          this.changeDetectorRef.markForCheck();
        }),
        filter((f) => f != null),
        switchMap((f) => this.fileQuery.isEditing(f.id, this.currentUserId)),
        takeUntil(this.unsubscribe$),
      )
      .subscribe((isEditing) => {
        this.isEditing = isEditing;
        this.changeDetectorRef.markForCheck();
      });

    this.fileVersionService.load(this.fileId()).pipe(take(1)).subscribe();

    this.fileQuery
      .getSelectedVersionId(this.fileId())
      .pipe(
        switchMap((versionId: string) =>
          this.fileVersionQuery.selectEntity(versionId),
        ),
        takeUntil(this.unsubscribe$),
      )
      .subscribe((fileVersion) => {
        if (fileVersion && fileVersion.content) {
          this.selectedVersionForDiff = fileVersion;
        } else {
          this.selectedVersionForDiff = undefined;
        }
      });

    this.isSaved$ = this.fileQuery.selectIsSaved(this.fileId());
  }

  editorInit(editor: any) {
    this.ngxEditor = editor;
    const hotKeys = this.settingsService.settings.Hotkeys;
    const bubbleKeys: string[] = [];
    const stopKeys: string[] = [];
    for (const [, hk] of Object.entries(hotKeys)) {
      const parts = (hk as any).keys.split('.');
      if (parts.length === 2) {
        if (parts[0] === 'control') parts[0] = 'ctrl';
        bubbleKeys.push(parts[0] + '+' + parts[1].toUpperCase());
      } else if (parts.length === 1) {
        stopKeys.push(parts[0].toUpperCase());
      }
    }
    try {
      const domNode = editor.getDomNode() as HTMLElement;
      if (domNode) {
        this.editorDomNode = domNode;

        this.keydownListener = (e: KeyboardEvent) => {
          const keyParts: string[] = [];
          if (e.ctrlKey || e.metaKey) keyParts.push('ctrl');
          if (e.altKey) keyParts.push('alt');
          keyParts.push(e.key.toUpperCase());
          const keyStr = keyParts.join('+');
          if (bubbleKeys.includes(keyStr)) {
            // Modifier+key hotkeys: bubble to @ngneat/hotkeys (e.g. Ctrl+S → FILE_SAVE)
            return;
          }
          if (stopKeys.includes(e.key.toUpperCase())) {
            // Single-key hotkeys (ENTER, ESCAPE): stop propagation so @ngneat/hotkeys
            // cannot call preventDefault(), which would block Monaco's NativeEditContext
            // beforeinput handler
            e.stopPropagation();
          }
          // All other keys (arrow keys, ctrl+Z, letters, etc.): propagate normally
          // so Monaco's document-level keybinding dispatcher can handle them
        };
        domNode.addEventListener('keydown', this.keydownListener);

        // Capture-phase listener: prevent Shift+? from inserting a character into the editor.
        // @ngneat/hotkeys registers the help shortcut (shift.?) with preventDefault:false, so the
        // dialog opens but Monaco also sees the keydown and inserts '?'. Using capture phase
        // ensures this runs before Monaco's inner-element listeners, suppressing character
        // insertion while still letting the event bubble to @ngneat/hotkeys at document level.
        this.captureKeydownListener = (e: KeyboardEvent) => {
          if (
            e.shiftKey &&
            !e.ctrlKey &&
            !e.altKey &&
            !e.metaKey &&
            e.key === '?'
          ) {
            e.preventDefault(); // Suppress '?' character insertion
            // No stopPropagation — @ngneat/hotkeys must still see this event to open the dialog
          }
        };
        domNode.addEventListener('keydown', this.captureKeydownListener, true);
      }
    } catch (err) {
      console.warn('Monaco keybinding configuration failed:', err);
    }
    // Right-click Paste fails silently when the browser blocks clipboard
    // reading; say why instead.
    try {
      this.menuPaste?.dispose();
      // Stays open until dismissed: the app's 2-second default is too short
      // to read these, and the message isn't repeated while it shows.
      const watch = watchMenuPaste((message) =>
        firstValueFrom(
          this.snackBar
            .open(message, 'Dismiss', { duration: 0 })
            .afterDismissed(),
        ),
      );
      this.menuPaste = watch;
      // Only a read that follows the right-click menu is the user's Paste.
      (
        editor as { onContextMenu(listener: () => void): unknown }
      ).onContextMenu(() => watch.arm());
    } catch (err) {
      console.warn('Paste message setup failed:', err);
    }
    this.updateModelLanguage();
    // setValue (isFlush) re-detects the line ending from the new content
    editor.onDidChangeModelContent((e: any) => {
      if (e.isFlush && !this.editorOptions.readOnly) {
        this.applyLineEnding();
      }
    });
    if (!this.editorOptions.readOnly) {
      this.applyLineEnding();
    }
  }

  // Sets the line ending that edited files are saved with. EditorLineEnding
  // is 'LF' (default) or 'CRLF'; any other value keeps the file's own endings.
  applyLineEnding(): void {
    const model = this.ngxEditor?.getModel();
    const monaco = (window as any).monaco;
    if (!model || !monaco) return;
    const setting = this.settingsService.settings.EditorLineEnding ?? 'LF';
    const eol = monaco.editor.EndOfLineSequence[setting];
    if (typeof eol === 'number') {
      model.setEOL(eol);
    }
  }

  get detectedLanguage(): string {
    const monaco = (window as any).monaco;
    if (!this.filename || !monaco) return 'plaintext';
    const dotIndex = this.filename.lastIndexOf('.');
    const ext = dotIndex !== -1 ? this.filename.substring(dotIndex) : '';
    if (!ext) return 'plaintext';
    return (
      monaco.languages
        .getLanguages()
        .find((l: any) => l.extensions?.includes(ext))?.id ?? 'plaintext'
    );
  }

  updateModelLanguage(): void {
    const model = this.ngxEditor?.getModel();
    const monaco = (window as any).monaco;
    if (!model || !monaco) return;
    monaco.editor.setModelLanguage(model, this.detectedLanguage);
  }

  updateEditorOptions(file: ModelFile): void {
    let writable = false;

    if (file && this.currentUserId) {
      writable = file.lockedById === this.currentUserId;
    }

    const theme = this.codeTheme === Theme.DARK ? 'vs-dark' : 'vs-light';
    const readOnly = !writable;

    if (
      this.editorOptions.theme === theme &&
      this.editorOptions.readOnly === readOnly
    ) {
      return;
    }

    if (this.ngxEditor) {
      // Update the live editor instance directly to avoid disposal/recreation,
      // which would destroy focus and keyboard state
      this.ngxEditor.updateOptions({ readOnly });
      const monaco = (window as any).monaco;
      if (monaco) {
        monaco.editor.setTheme(theme);
      }
      // Keep editorOptions in sync for future editor creation (e.g. view switches)
      this.editorOptions.readOnly = readOnly;
      this.editorOptions.theme = theme;
      // Focus the editor when entering edit mode so the user can type immediately
      if (!readOnly) {
        this.applyLineEnding();
        this.ngxEditor.focus();
      }
    } else {
      // No live editor — set options for initial creation
      this.editorOptions = {
        theme,
        language: 'plaintext',
        automaticLayout: true,
        readOnly,
        scrollBeyondLastLine: false,
      };
    }
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes.file && !changes.file.firstChange) {
      this.code = changes.file.currentValue.editorContent;
      this.changeDetectorRef.markForCheck();
    }
    const breadcrumb = this.breadcrumb();
    if (breadcrumb && breadcrumb.length > 0) {
      this.breadcrumbString = '';
      breadcrumb.forEach((bc) => {
        this.breadcrumbString = this.breadcrumbString + '  >  ' + bc.name;
      });
    }
  }

  codeChangedEventHandler(event) {
    // Monaco emits its line-ending-normalized copy of the content when a file
    // loads and when applyLineEnding() runs; neither is an edit
    if (!isSameContent(event, this.file.editorContent)) {
      this.fileService.updateEditorContent(this.file.id, this.code);
    }
  }

  saveFile() {
    this.fileService
      .updateFileContent(this.file.id, this.file.editorContent)
      .pipe(take(1))
      .subscribe(() => {
        this.fileVersionService.load(this.file.id).pipe(take(1)).subscribe();
      });
  }

  discardFileChanges() {
    this.fileService.updateEditorContent(this.file.id, this.file.content);
  }

  forceUnlockFile() {
    this.confirmService
      .confirm({
        title: 'Force release of open file?',
        message: `${this.file.lockedByName} has this file open for editing and may have unsaved changes.  Have you contacted ${this.file.lockedByName}?  Are you sure that you want to discard unsaved changes?`,
        confirmText: 'Force Release',
        cancelText: 'Cancel',
      })
      .afterClosed()
      .pipe(take(1))
      .subscribe((confirmed) => {
        if (confirmed) {
          this.fileService.forceUnlockFile(this.file.id);
        }
      });
  }

  insertModuleFn(event) {
    // With the project, the API needs ViewProject on it instead of ViewModules.
    this.moduleService
      .createVersionSnippet({ ...event, projectId: this.projectId() })
      .pipe(take(1))
      .subscribe((snippet) => {
        this.code = this.code + '\n' + snippet + '\n';
        this.changeDetectorRef.markForCheck();
      });
  }

  getModuleFn(event) {
    // Not from the store: it may hold a module this project may no longer use.
    this.moduleLookup?.unsubscribe();
    this.selectedModule.set(undefined);
    this.moduleLookup = this.moduleService
      .loadModuleById(event.id, this.projectId())
      .pipe(take(1))
      .subscribe((module) => this.selectedModule.set(module));
  }

  getVersionFn(event) {
    this.fileVersionService
      .loadFileVersionById(event.id)
      .pipe(take(1))
      .subscribe();
    if (
      this.selectedVersionForDiff &&
      event.id === this.selectedVersionForDiff.id
    ) {
      this.fileService.setSelectedVersionId(this.file.id, '');
    } else {
      this.fileService.setSelectedVersionId(this.file.id, event.id);
    }
  }

  revertToVersionFn(event) {
    this.fileVersionService
      .loadFileVersionById(event.fileVersion.id)
      .pipe(take(1))
      .subscribe((file) => {
        if (file.content === null || file.content === '') {
          this.confirmService.confirm({
            title: 'No Content',
            message: 'This version has no content.  Revert canceled.',
            confirmText: '',
            cancelText: 'Ok',
          });
        } else {
          if (this.isEditing) {
            this.confirmService
              .confirm({
                title: 'Revert?',
                message:
                  'Are you sure that you want to overwrite the current file?',
              })
              .afterClosed()
              .pipe(take(1))
              .subscribe((confirmed) => {
                if (confirmed) {
                  this.code = file.content;
                  this.fileService.updateEditorContent(this.file.id, this.code);
                  this.changeDetectorRef.markForCheck();
                  if (this.selectedVersionForDiff) {
                    this.fileService.setSelectedVersionId(this.file.id, '');
                  }
                  this.saveFile();
                }
              });
          } else {
            this.confirmService.confirm({
              title: 'Not in Edit Mode',
              message: 'The current file must be in edit mode to revert.',
              confirmText: '',
              cancelText: 'Ok',
            });
          }
        }
      });
  }

  sidebarChangedFn(event, tostate) {
    if (event) {
      switch (event) {
        case 'versions': {
          this.sidebarViewChanged.emit(event);
          break;
        }
        case 'modules': {
          this.sidebarViewChanged.emit(event);
          this.fileService.setSelectedVersionId(this.file.id, '');
        }
      }
    }
    this.sidebarChanged.emit(tostate);
  }

  toggleSidebar($event, tostate) {
    if (this.sidebarOpen !== tostate) {
      this.sidebarChanged.emit(tostate);
    }
  }

  resetSidebar() {
    this.sidebarChanged.emit(false);
    this.sidebarViewChanged.emit('');
  }

  resizingFn(event) {
    this.sidenavWidth = Math.max(event.rectangle.width, SIDEBAR_MIN_WIDTH);
  }

  resizeEndFn(event) {
    this.sidenavWidthChanged.emit(
      Math.max(event.rectangle.width, SIDEBAR_MIN_WIDTH),
    );
  }

  // the designer reviews the change, and other files it needs, before anything is saved
  editWithAi() {
    this.dialog
      .open<
        AiTerraformDraftDialogComponent,
        AiTerraformDraftDialogData,
        ModelFile[]
      >(AiTerraformDraftDialogComponent, {
        data: {
          directoryId: this.file.directoryId,
          directoryName:
            this.directoryQuery.getEntity(this.file.directoryId)?.name ??
            'this directory',
          fileId: this.file.id,
          fileName: this.file.name,
        },
        width: '1000px',
        maxWidth: '95vw',
        maxHeight: '90vh',
      })
      .afterClosed()
      .subscribe((files) =>
        files?.forEach((file) => this.fileService.fileUpdated(file)),
      );
  }

  lockFile() {
    this.fileService.lockFile(this.file.id);
  }

  unlockFile() {
    this.fileService.unlockFile(this.file.id);
  }

  adminLockFile() {
    this.fileService.adminLockFile(this.file.id);
  }

  adminUnlockFile() {
    this.fileService.adminUnlockFile(this.file.id);
  }

  ngOnDestroy() {
    this.moduleLookup?.unsubscribe();
    this.unsubscribe$.next(null);
    this.unsubscribe$.complete();

    if (this.editorDomNode) {
      if (this.keydownListener) {
        this.editorDomNode.removeEventListener('keydown', this.keydownListener);
      }
      if (this.captureKeydownListener) {
        this.editorDomNode.removeEventListener(
          'keydown',
          this.captureKeydownListener,
          true,
        );
      }
    }

    this.menuPaste?.dispose();
    this.ngxEditor?.dispose();
  }
}
