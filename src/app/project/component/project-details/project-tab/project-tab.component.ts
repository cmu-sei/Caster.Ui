// Copyright 2021 Carnegie Mellon University. All Rights Reserved.
// Released under a MIT (SEI)-style license. See LICENSE.md in the project root for license information.

import {
  ChangeDetectorRef,
  Component,
  HostListener,
  OnChanges,
  OnDestroy,
  OnInit,
  SimpleChanges,
  inject,
  input,
  output,
} from '@angular/core';
import {
  Breadcrumb,
  ProjectObjectType,
  ProjectQuery,
  ProjectService,
  ProjectUI,
  Tab,
} from '../../../state';
import { DirectoryQuery } from 'src/app/directories/state';
import {
  FileQuery,
  FileService,
  isFileContentChanged,
} from 'src/app/files/state';
import { WorkspaceQuery } from 'src/app/workspace/state';
import {
  MatTab,
  MatTabGroup,
  MatTabLabel,
  MatTabContent,
} from '@angular/material/tabs';
import {
  BehaviorSubject,
  combineLatest,
  EMPTY,
  iif,
  merge,
  Observable,
  Subject,
  Subscription,
} from 'rxjs';
import {
  catchError,
  filter,
  map,
  mergeMap,
  shareReplay,
  switchMap,
  take,
  takeUntil,
  tap,
  withLatestFrom,
} from 'rxjs/operators';
import { offeredModules } from 'src/app/module-scopes/module-scope-rules';
import { ModuleQuery, ModuleService } from 'src/app/modules/state';
import { CrucibleDialogService } from '@cmusei/crucible-common';
import { CanComponentDeactivate } from 'src/app/sei-cwd-common/cwd-route-guards/can-deactivate.guard';
import { CurrentUserQuery } from 'src/app/users/state';
import { DesignQuery } from 'src/app/designs/state/design.query';
import {
  Design,
  Directory,
  ModelFile,
  Module,
  Project,
  Workspace,
} from 'src/app/generated/caster-api';
import { PermissionService } from 'src/app/permissions/permission.service';
import { MatIconButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { EditorComponent } from '../../../../editor/component/editor/editor.component';
import { WorkspaceContainerComponent } from '../../../../workspace/components/workspace-container/workspace-container.component';
import { DesignComponent } from '../../../../designs/components/design/design.component';
import { AsyncPipe } from '@angular/common';

@Component({
  selector: 'cas-project-tab',
  templateUrl: './project-tab.component.html',
  styleUrls: ['./project-tab.component.scss'],
  imports: [
    MatTabGroup,
    MatTab,
    MatTabLabel,
    MatIconButton,
    MatIcon,
    MatTabContent,
    EditorComponent,
    WorkspaceContainerComponent,
    DesignComponent,
    AsyncPipe,
  ],
})
export class ProjectTabComponent
  implements OnInit, OnDestroy, OnChanges, CanComponentDeactivate
{
  private projectService = inject(ProjectService);
  private projectQuery = inject(ProjectQuery);
  private moduleService = inject(ModuleService);
  private moduleQuery = inject(ModuleQuery);
  private directoryQuery = inject(DirectoryQuery);
  private workspaceQuery = inject(WorkspaceQuery);
  private fileQuery = inject(FileQuery);
  private fileService = inject(FileService);
  private confirmService = inject(CrucibleDialogService);
  private currentUserQuery = inject(CurrentUserQuery);
  private changeDetectorRef = inject(ChangeDetectorRef);
  private designQuery = inject(DesignQuery);
  private permissionService = inject(PermissionService);

  readonly project = input<Project>(undefined);
  readonly projectUI = input<ProjectUI>(undefined);
  readonly closeTab = output<string>();
  readonly tabChanged = output<{
    index: number;
    tab: MatTab;
  }>();

  public tabType = ProjectObjectType;
  // public selectedTab: Tab;
  public selectedTab$: Subscription;
  /** The ids of the Modules the project may use, once the API has listed them. */
  private offeredIds$ = new BehaviorSubject<ReadonlySet<string> | null>(null);
  /** The Modules the file editor offers. */
  public modules$: Observable<Module[]>;
  public showTabs: boolean;
  public projectObjectNames = new Map<string, string>();
  private tabSubscriptions = new Map<string, Subscription>();
  private tabChangeRequested$ = new Subject();
  private unsubscribe$ = new Subject();
  public sidebarOpen$: Observable<boolean>;
  public sidebarView$: Observable<string>;
  public sidebarWidth$: Observable<number>;
  public breadcrumb$: Observable<Breadcrumb[]>;
  public canEdit$: Observable<boolean>;
  public canAdminLock$: Observable<boolean>;
  public canManage$: Observable<boolean>;

  /**
   * ngOninit handles initialization required for all open tabs
   */
  ngOnInit() {
    this.canEdit$ = this.permissionService.canEditProject(this.project().id);
    this.canAdminLock$ = this.permissionService.canAdminLockProject(
      this.project().id,
    );
    this.canManage$ = this.permissionService.canManageProject(
      this.project().id,
    );
    this.moduleService
      .loadForProject(this.project().id, false)
      .pipe(take(1))
      .subscribe((modules) =>
        this.offeredIds$.next(new Set(modules.map((x) => x.id))),
      );
    this.modules$ = combineLatest([
      this.moduleQuery.selectAll(),
      this.offeredIds$,
    ]).pipe(map(([modules, ids]) => offeredModules(modules, ids)));
    this.sidebarOpen$ = this.projectQuery.getRightSidebarOpen$(
      this.project().id,
    );
    this.sidebarView$ = this.projectQuery.getRightSidebarView$(
      this.project().id,
    );
    this.sidebarWidth$ = this.projectQuery.getRightSidebarWidth(
      this.project().id,
    );

    // Subscribe when the tab changes.
    this.selectedTab$ = this.projectQuery
      .selectSelectedTab(this.project().id)
      .pipe(
        filter((selectedTab) => selectedTab >= 0),
        // since the selected tab is only an index we need to get the open tabs data from the openTabs array.
        // we use withLatestFrom() so this is only triggered the the selected tab is changed.
        withLatestFrom(this.projectQuery.selectOpenTabs(this.project().id)),
        // return the Tabs data
        map(([selectedTab, openTabs]) => {
          const tab = openTabs[selectedTab];
          this.showTabs = !!openTabs && openTabs.length > 0 ? true : false;

          if (tab) {
            this.updateBreadcrumb(tab);
          }

          return tab;
        }),
        filter((tab) => tab != null),
        // Set the breadcrumb based on the currently selected tab.
        tap((tab: Tab) => {
          this.breadcrumb$ = this.projectQuery.selectTabBreadcrumb(
            this.project().id,
            tab.id,
          );
          this.updateBreadcrumb(tab);
        }),
        // Use a switchMap to detect the tab type and call the appropriate query.
        switchMap((tab: Tab) => {
          switch (tab.type) {
            case ProjectObjectType.FILE:
              return this.fileQuery.selectEntity(tab.id).pipe(
                // replaces the results selector and returns the tab along with the file entity.
                map((file) => [tab, file]),
              );
            case ProjectObjectType.WORKSPACE:
              return this.workspaceQuery.selectEntity(tab.id).pipe(
                // replaces the results selector and returns the tab along with the workspace entity.
                map((workspace) => [tab, workspace]),
              );
            case ProjectObjectType.DIRECTORY:
              return this.directoryQuery.selectEntity(tab.id).pipe(
                // replaces the results selector and returns the tab along with the directory entity.
                map((directory) => [tab, directory]),
              );
            case ProjectObjectType.DESIGN:
              return this.designQuery.selectEntity(tab.id).pipe(
                // replaces the results selector and returns the tab along with the directory entity.
                map((design) => [tab, design]),
              );
          }
        }),
        // Filter for undefined entities. Typically undefined on initial load. (prevents errors)
        filter(([tab, entity]) => entity !== undefined),
        switchMap(([tab, entity]: [Tab, any]) => {
          switch (tab.type) {
            case ProjectObjectType.FILE:
              return iif(
                () => entity.content == null,
                this.fileService.loadFile(entity.id).pipe(take(1)),
                EMPTY,
              );

            case ProjectObjectType.WORKSPACE:
              return EMPTY;
            case ProjectObjectType.DESIGN:
              return EMPTY;
          }
        }),
        shareReplay({ bufferSize: 1, refCount: true }),
        // unsubscribe automatically when the component is destroyed.
        takeUntil(this.unsubscribe$),
      )
      .subscribe();

    // Subscribe to each open tab for changes.
    this.projectQuery
      .selectOpenTabs(this.project().id)
      .pipe(
        tap((openTabs) => {
          openTabs.forEach((tab) => this.updateBreadcrumb(tab));
        }),
        switchMap((openTabs) => {
          const subs = openTabs.map((tab) =>
            this.projectQuery
              .selectTabBreadcrumb(this.project().id, tab.id)
              .pipe(take(1)),
          );
          return merge(subs);
        }),
        mergeMap((tabSub) => tabSub),
        tap((obj) => {
          this.watchForChanges();
        }),
        shareReplay({ bufferSize: 1, refCount: true }),
        takeUntil(this.unsubscribe$),
        catchError((err) => {
          console.log(err);
          return EMPTY;
        }),
      )
      .subscribe();

    this.setProjectObjectNames();
  }

  ngOnChanges(changes: SimpleChanges) {
    // The openTabs subscription in ngOnInit fires before this input catches up,
    // so watchForChanges sees the previous tabs there; watch again once it has.
    if (changes.projectUI && !changes.projectUI.firstChange) {
      this.watchForChanges();
    }
  }

  watchForChanges() {
    // unsubscribe from closed tab changes
    this.tabSubscriptions.forEach((sub, tabId) => {
      const isClosed =
        !this.showTabs ||
        !this.projectUI().openTabs.some((t) => t.id === tabId);
      if (isClosed) {
        sub.unsubscribe();
        this.tabSubscriptions.delete(tabId);
      }
    });
    // subscribe to open tab changes
    if (this.showTabs) {
      for (let i = 0; i < this.projectUI().openTabs.length; i++) {
        const projectUI = this.projectUI();
        if (i === projectUI.selectedTab) {
          // subscribe to the total path for the selected tab to get path changes for breadcrumb
          const tabBreadcrumbs = projectUI.openTabs[i].breadcrumb;
          if (tabBreadcrumbs) {
            tabBreadcrumbs.forEach((bc) => {
              switch (bc.type) {
                case ProjectObjectType.FILE:
                  this.fileQuery
                    .selectEntity(bc.id)
                    .pipe(takeUntil(this.tabChangeRequested$))
                    .subscribe((f) => {
                      this.fileChangeHandler(f);
                    });
                  break;
                case ProjectObjectType.DIRECTORY:
                  this.directoryQuery
                    .selectEntity(bc.id)
                    .pipe(takeUntil(this.tabChangeRequested$))
                    .subscribe((d) => {
                      this.directoryChangeHandler(d);
                    });
                  break;
                case ProjectObjectType.WORKSPACE:
                  this.workspaceQuery
                    .selectEntity(bc.id)
                    .pipe(takeUntil(this.tabChangeRequested$))
                    .subscribe((w) => {
                      this.workspaceChangeHandler(w);
                    });
                  break;
                default:
                  break;
              }
            });
          }
        }
        // Every open tab, selected or not, watches its own entity so a rename reaches
        // its label. These are kept off tabChangeRequested$: mat-tab-group emits
        // selectedTabChange when a tab opens, which would drop the watch at once.
        const tab = projectUI.openTabs[i];
        const alreadyWatching = this.tabSubscriptions.has(tab.id);
        if (!alreadyWatching) {
          switch (tab.type) {
            case ProjectObjectType.FILE:
              this.tabSubscriptions.set(
                tab.id,
                this.fileQuery.selectEntity(tab.id).subscribe((f) => {
                  this.fileChangeHandler(f);
                }),
              );
              break;
            case ProjectObjectType.WORKSPACE:
              this.tabSubscriptions.set(
                tab.id,
                this.workspaceQuery.selectEntity(tab.id).subscribe((f) => {
                  this.workspaceChangeHandler(f);
                }),
              );
              break;
            case ProjectObjectType.DESIGN:
              this.tabSubscriptions.set(
                tab.id,
                this.designQuery.selectEntity(tab.id).subscribe((d) => {
                  this.designChangeHandler(d);
                }),
              );
              break;
            default:
              break;
          }
        }
      }
    }
  }

  setProjectObjectNames() {
    if (this.showTabs) {
      this.projectUI().openTabs.forEach((tab) => {
        this.projectObjectNames[tab.id] = tab.name;
        if (!!tab.breadcrumb) {
          tab.breadcrumb.forEach((bc) => {
            this.projectObjectNames[bc.id] = bc.name;
          });
        }
      });
      this.changeDetectorRef.markForCheck();
    }
  }

  fileChangeHandler(file: ModelFile) {
    if (file && file.name !== this.projectObjectNames[file.id]) {
      this.projectObjectNames[file.id] = file.name;
      // this.updateBreadcrumb();
      this.changeDetectorRef.markForCheck();
    }
  }

  directoryChangeHandler(d: Directory) {
    if (d && d.name !== this.projectObjectNames[d.id]) {
      this.projectObjectNames[d.id] = d.name;
      // this.updateBreadcrumb();
      this.changeDetectorRef.markForCheck();
    }
  }

  workspaceChangeHandler(ws: Workspace) {
    if (ws && ws.name !== this.projectObjectNames[ws.id]) {
      this.projectObjectNames[ws.id] = ws.name;
      // this.updateBreadcrumb();
      this.changeDetectorRef.markForCheck();
    }
  }

  designChangeHandler(d: Design) {
    if (d && d.name !== this.projectObjectNames[d.id]) {
      this.projectObjectNames[d.id] = d.name;
      this.changeDetectorRef.markForCheck();
    }
  }

  /**
   * This method is used to CREATE and UPDATE breadcrumbs
   * @param updatedProjectObjectId the ID of the project object that was changed that necessitated the change
   *                                A null value indicates that all breadcrumbs should be created.
   */
  updateBreadcrumb(tab: Tab) {
    let newBreadcrumb: Breadcrumb[];
    let obj: ModelFile | Workspace;

    switch (tab.type) {
      case ProjectObjectType.FILE:
        obj = this.fileQuery.getEntity(tab.id);
        break;
      case ProjectObjectType.WORKSPACE:
        obj = this.workspaceQuery.getEntity(tab.id);
        break;
      case ProjectObjectType.DESIGN:
        obj = this.designQuery.getEntity(tab.id);
        break;
    }
    if (obj) {
      this.projectObjectNames[tab.id] = obj.name;
      newBreadcrumb = this.projectService.createBreadcrumb(
        this.project(),
        obj,
        tab.type,
      );
      this.projectService.updateTabBreadcrumb(tab.id, newBreadcrumb);
      /*
      this.projectQuery.selectTabBreadcrumb(this.project.id, obj.id).pipe(takeUntil(this.tabChangeRequested$)).subscribe(breadcrumb => {
        this.watchForChanges();
      });
      this.changeDetectorRef.markForCheck();
      */
    } else {
      console.log(
        tab.type.toString() + ': ' + tab.id + ' was not found with the query.',
      );
    }
  }

  closeTabClickHandler(tab: Tab) {
    switch (tab.type) {
      case ProjectObjectType.FILE:
        if (this.isFileContentChanged(tab.id)) {
          this.confirmService
            .confirm({
              title: 'Not all changes have been saved!!!',
              message:
                'Would you like to continue closing and discard your changes?',
              confirmText: 'Discard Changes',
              cancelText: 'Cancel',
            })
            .afterClosed()
            .subscribe((confirmed) => {
              if (confirmed) {
                this.closeFileTab(tab.id);
              }
            });
        } else {
          this.closeFileTab(tab.id);
        }
        break;
      default:
        this.closeTab.emit(tab.id);
        break;
    }
  }

  closeFileTab(fileId: string) {
    const file = this.fileQuery.getEntity(fileId);

    if (file && file.lockedById) {
      const userId = this.currentUserQuery.getValue().id;

      if (file.lockedById === userId) {
        this.fileService.unlockFile(fileId);
      }
    }

    // discard changes — only meaningful when the file still exists in the store
    if (file) {
      this.fileService.updateEditorContent(file.id, file.content);
      this.fileService.setSave(file.id, true);
    }

    this.closeTab.emit(fileId);
  }

  tabChangeClickHandler($event) {
    this.tabChanged.emit($event);
    this.tabChangeRequested$.next(null);
  }

  isFileContentChanged(fileId: string): boolean {
    return isFileContentChanged(this.fileQuery.getEntity(fileId));
  }

  // True only once the tab's referenced entity is hydrated into its store.
  // The tab strip is driven by persisted openTabs, but the inner component
  // (e.g. cas-workspace-container) fires HTTP/SignalR requests on mount, so
  // it must wait — otherwise a tab pointing at a deleted entity will trigger
  // a server "does not exist" error before pruneDeletedTabs runs.
  tabEntityExists(tab: Tab): boolean {
    switch (tab.type) {
      case ProjectObjectType.FILE:
        return this.fileQuery.hasEntity(tab.id);
      case ProjectObjectType.WORKSPACE:
        return this.workspaceQuery.hasEntity(tab.id);
      case ProjectObjectType.DESIGN:
        return this.designQuery.hasEntity(tab.id);
      default:
        return true;
    }
  }

  sidebarChangedFn(event) {
    this.projectService.setRightSidebarOpen(this.project().id, event);
  }

  sidebarViewChangedFn(event) {
    this.projectService.setRightSidebarView(this.project().id, event);
  }

  sidebarWidthChangedFn(event) {
    this.projectService.setRightSidebarWidth(this.project().id, event);
  }

  // @HostListener handles browser refresh, close, etc.
  @HostListener('window:beforeunload')
  canDeactivate(): Observable<boolean> | Promise<boolean> | boolean {
    // check if there are pending changes
    // returning true will navigate without confirmation
    // returning false will show a confirm dialog before navigating away
    const projectUI = this.projectUI();
    const thereAreUnsavedChanges =
      projectUI.openTabs &&
      projectUI.openTabs.some((tab) => {
        return (
          tab.type === ProjectObjectType.FILE &&
          this.isFileContentChanged(tab.id)
        );
      });
    return !thereAreUnsavedChanges;
  }

  ngOnDestroy() {
    this.unsubscribe$.next(null);
    this.unsubscribe$.complete();
    this.tabChangeRequested$.next(null);
    this.tabChangeRequested$.complete();

    this.tabSubscriptions.forEach((sub) => sub.unsubscribe());
    this.tabSubscriptions.clear();
  }
}
