/*
Copyright 2021 Carnegie Mellon University. All Rights Reserved. 
 Released under a MIT (SEI)-style license. See LICENSE.md in the project root for license information.
*/

import {
  Component,
  OnInit,
  ChangeDetectionStrategy,
  TemplateRef,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';
import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import { BehaviorSubject, combineLatest, Observable, of } from 'rxjs';
import { catchError, finalize, map, take } from 'rxjs/operators';
import { ModuleVariablesResult } from 'src/app/editor/component/module-variables/module-variables.models';
import {
  DesignModule,
  Module,
  ProjectModuleAccess,
  Variable,
} from 'src/app/generated/caster-api';
import {
  isOutsideAccess,
  offeredModules,
} from 'src/app/module-scopes/module-scope-rules';
import { ModuleScopeService } from 'src/app/module-scopes/module-scope.service';
import { ModuleQuery, ModuleService } from 'src/app/modules/state';
import { DesignModuleQuery } from '../../state/design-modules/design-module.query';
import { DesignModuleService } from '../../state/design-modules/design-module.service';
import { VariablesQuery } from '../../state/variables/variables.query';
import { toTerraformName } from 'src/app/shared/models/validator-patterns';
import { MatButton } from '@angular/material/button';
import { ModuleListComponent } from '../../../editor/component/module-list/module-list.component';
import { ModuleVariablesComponent } from '../../../editor/component/module-variables/module-variables.component';
import { DesignModuleComponent } from './design-module/design-module.component';
import { AsyncPipe } from '@angular/common';

@Component({
  selector: 'cas-design-modules',
  templateUrl: './design-modules.component.html',
  styleUrls: ['./design-modules.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatButton,
    ModuleListComponent,
    ModuleVariablesComponent,
    DesignModuleComponent,
    AsyncPipe,
  ],
})
export class DesignModulesComponent implements OnInit {
  private moduleService = inject(ModuleService);
  private moduleScopeService = inject(ModuleScopeService);
  moduleQuery = inject(ModuleQuery);
  private designModulesService = inject(DesignModuleService);
  private designModuleQuery = inject(DesignModuleQuery);
  private variablesQuery = inject(VariablesQuery);
  private dialog = inject(MatDialog);

  readonly designId = input<string>(undefined);

  /** The project of the Design, for the Modules it may use. */
  readonly projectId = input<string>(undefined);

  readonly canEdit = input<boolean>(undefined);

  // #region showModuleListSubject
  private showModuleListSubject = new BehaviorSubject(false);
  public showModuleList$ = this.showModuleListSubject.asObservable();

  public set showModuleList(val: boolean) {
    this.showModuleListSubject.next(val);
  }

  public get showModuleList() {
    return this.showModuleListSubject.getValue();
  }
  // #endregion

  private savingSubject = new BehaviorSubject(false);
  public saving$ = this.savingSubject.asObservable();

  /** The ids of the Modules the project may use, once the API has listed them. */
  private readonly offeredIds = signal<ReadonlySet<string> | null>(null);

  /** The Modules Add Module offers. */
  public modules$ = combineLatest([
    this.moduleQuery.selectAll(),
    toObservable(this.offeredIds),
  ]).pipe(map(([modules, ids]) => offeredModules(modules, ids)));

  /** What the project may use, to mark the Design's Modules outside it. */
  readonly access = signal<ProjectModuleAccess | null>(null);
  readonly isOutsideAccess = isOutsideAccess;

  public designModules$: Observable<DesignModule[]>;
  public variables$: Observable<Variable[]>;
  public outputs$: Observable<any[]>;

  // the module being added, shown in addDialog until it is saved or cancelled
  public newModule: Module;
  public newModuleName: string;
  private addDialogRef: MatDialogRef<unknown>;

  readonly addDialogTemplate = viewChild<TemplateRef<unknown>>('addDialog');

  ngOnInit(): void {
    this.moduleService
      .loadForProject(this.projectId(), true)
      .subscribe((modules) =>
        this.offeredIds.set(new Set(modules.map((x) => x.id))),
      );
    // Only the marks depend on this, so without it the Design is shown unmarked.
    this.moduleScopeService
      .loadProjectAccess(this.projectId())
      .pipe(catchError(() => of(null)))
      .subscribe((access) => this.access.set(access));
    this.moduleService.loadByDesignId(this.designId(), true, true).subscribe();

    this.designModules$ = this.designModuleQuery.getByDesignId(this.designId());
    this.designModulesService.loadByDesignId(this.designId()).subscribe();

    this.variables$ = this.variablesQuery.selectByDesignId(this.designId());
    this.outputs$ = this.designModuleQuery.getOutputsByDesignId(
      this.designId(),
    );
  }

  trackByFn(_index, item) {
    return item.id;
  }

  // Open the module's variables before creating it, so it is saved with a version
  // and its required values rather than as an empty module that can't be planned.
  getModuleFn(moduleId: string) {
    this.moduleService
      .loadModuleById(moduleId, this.projectId())
      .pipe(take(1))
      .subscribe((module) => {
        if (!module.versions?.length) {
          return;
        }

        this.newModule = module;
        this.newModuleName = this.uniqueName(toTerraformName(module.name));
        this.addDialogRef = this.dialog.open(this.addDialogTemplate(), {
          minWidth: '400px',
          maxWidth: '90vw',
        });
      });
  }

  // Each module is a block in the same generated file, so a repeated name is a
  // duplicate module error; number the default when the name is taken.
  private uniqueName(name: string): string {
    const taken = new Set(
      this.designModuleQuery
        .getAll()
        .filter((x) => x.designId == this.designId())
        .map((x) => x.name),
    );

    let unique = name;
    for (let i = 2; taken.has(unique); i++) {
      unique = `${name}_${i}`;
    }

    return unique;
  }

  onAddComplete(event: ModuleVariablesResult) {
    if (!event) {
      this.addDialogRef?.close();
      return;
    }

    this.savingSubject.next(true);
    this.designModulesService
      .create({
        designId: this.designId(),
        moduleId: this.newModule.id,
        name: event.moduleName,
        moduleVersion: event.versionName,
        values: event.variableValues.filter(
          (x) => event.changedVariables.includes(x.name) && !!x.value,
        ),
      })
      .pipe(finalize(() => this.savingSubject.next(false)))
      .subscribe(() => {
        this.addDialogRef?.close();
        this.showModuleList = false;
      });
  }
}
