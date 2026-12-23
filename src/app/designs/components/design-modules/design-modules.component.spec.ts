// Copyright 2026 Carnegie Mellon University. All Rights Reserved.
// Released under a MIT (SEI)-style license. See LICENSE.md in the project root for license information.

import { describe, it, expect, vi } from 'vitest';
import { Component, getDebugNode, input, output } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { screen } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import { Observable, of, Subject, throwError } from 'rxjs';
import { MatButtonModule } from '@angular/material/button';
import { MatDialogModule } from '@angular/material/dialog';
import { ModuleVariablesResult } from 'src/app/editor/component/module-variables/module-variables.models';
import {
  DesignModule,
  DesignsModulesService,
  Module,
  ModuleScopesService,
  ModulesService,
  ProjectModuleAccess,
  Variable,
} from 'src/app/generated/caster-api';
import { ApiStub } from 'src/app/test-utils/api-stub';
import { renderComponent } from 'src/app/test-utils/render-component';
import {
  captureUnhandledRxErrors,
  flush,
} from 'src/app/test-utils/unhandled-rx-errors';
import { ModuleStore } from 'src/app/modules/state/module.store';
import { VariablesStore } from '../../state/variables/variables.store';
import { DesignModulesComponent } from './design-modules.component';
import { DesignModuleComponent } from 'src/app/designs/components/design-modules/design-module/design-module.component';
import { ModuleListComponent } from 'src/app/editor/component/module-list/module-list.component';
import { ModuleVariablesComponent } from 'src/app/editor/component/module-variables/module-variables.component';

@Component({ selector: 'cas-module-list', template: '' })
class ModuleListStub {
  readonly modules = input<Module[]>(undefined);
  readonly isEditing = input<boolean>(undefined);
  readonly getModule = output<{
    id: string;
    name: string;
  }>();
}

@Component({ selector: 'cas-design-module', template: '' })
class DesignModuleStub {
  readonly designModule = input<DesignModule>(undefined);
  readonly module = input<Module>(undefined);
  readonly projectId = input<string>(undefined);
  readonly outsideAccess = input<boolean>(undefined);
  readonly canEdit = input<boolean>(undefined);
}

@Component({
  selector: 'cas-module-variables',
  template: '',
})
class ModuleVariablesStub {
  readonly selectedModule = input<Module>(undefined);
  readonly name = input<string>(undefined);
  readonly readOnly = input<boolean>(undefined);
  readonly variables = input<Variable[]>(undefined);
  readonly outputs = input<unknown[]>(undefined);
  readonly isSaving = input<boolean>(undefined);
  readonly requireChanges = input<boolean>(undefined);
  readonly requireValues = input<boolean>(undefined);
  readonly submitButtonText = input<string>(undefined);
  readonly variablesSelected = output<ModuleVariablesResult>();
}

const pickedModule: Module = {
  id: 'mod1',
  name: 'web server',
  path: 'g/web',
  versions: [
    { id: 'ver2', name: 'v2', outputs: [] },
    { id: 'ver1', name: 'v1', outputs: [{ name: 'ip' }] },
  ],
};

interface Setup {
  canEdit: boolean;
  stored?: DesignModule[];
  picked?: Module;
  create?: () => Observable<DesignModule>;
  /** The Modules the Design already uses, as the API lists them by Design. */
  used?: Module[];
  /** Answers that list in place of used. */
  usedList?: Observable<Module[]>;
  /** Modules another page left in the store. */
  inStore?: Module[];
  access?: () => Observable<ProjectModuleAccess>;
}

async function renderDesignModules({
  canEdit,
  stored = [
    {
      id: 'dm1',
      designId: 'd1',
      moduleId: 'mod1',
      name: 'web',
      moduleVersion: 'v1',
      values: [],
    },
  ],
  picked = pickedModule,
  create = () =>
    of<DesignModule>({
      id: 'dm2',
      designId: 'd1',
      moduleId: 'mod1',
      name: 'web_server',
      values: [],
    }),
  used = [],
  usedList,
  inStore = [],
  access = () => of<ProjectModuleAccess>({ restricted: false }),
}: Setup) {
  const modulesApi = {
    // The fourth argument is the Design the Modules are listed for.
    getAllModules: vi.fn((...args: unknown[]) =>
      args[3]
        ? (usedList ?? of<Module[]>(structuredClone(used)))
        : of<Module[]>([{ id: 'mod1', name: 'web server', path: 'g/web' }]),
    ),
    getModule: vi.fn((_id: string) => of<Module>(structuredClone(picked))),
  } satisfies ApiStub<ModulesService>;
  const moduleScopesApi = {
    getProjectModuleScopes:
      vi.fn<(projectId: string) => Observable<ProjectModuleAccess>>(access),
  } satisfies ApiStub<ModuleScopesService>;
  const designModulesApi = {
    getDesignModulesByDesign: vi.fn((_designId: string) =>
      of<DesignModule[]>(structuredClone(stored)),
    ),
    createDesignModule: vi.fn(create),
  } satisfies ApiStub<DesignsModulesService>;
  const view = await renderComponent(DesignModulesComponent, {
    childStubs: [
      { replace: ModuleListComponent, with: ModuleListStub },
      { replace: DesignModuleComponent, with: DesignModuleStub },
      { replace: ModuleVariablesComponent, with: ModuleVariablesStub },
    ],
    imports: [MatButtonModule, MatDialogModule],
    providers: [
      { provide: ModulesService, useValue: modulesApi },
      { provide: ModuleScopesService, useValue: moduleScopesApi },
      { provide: DesignsModulesService, useValue: designModulesApi },
    ],
    inputs: { designId: 'd1', projectId: 'p1', canEdit },
  });
  TestBed.inject(ModuleStore).upsertMany(structuredClone(inStore));
  TestBed.inject(VariablesStore).set([
    { id: 'v1', designId: 'd1', name: 'region', terraform: 'var.region' },
    { id: 'v9', designId: 'd9', name: 'other', terraform: 'var.other' },
  ]);
  const designModules = (): DesignModuleStub[] =>
    view.fixture.debugElement
      .queryAll(By.directive(DesignModuleStub))
      .map((d) => d.componentInstance);
  const moduleList = (): ModuleListStub | undefined =>
    view.fixture.debugElement.query(By.directive(ModuleListStub))
      ?.componentInstance;
  // The add dialog renders in the overlay, outside the fixture's debug tree.
  const addDialog = (): ModuleVariablesStub | undefined => {
    const element = document.querySelector('cas-module-variables');
    return element ? getDebugNode(element)?.componentInstance : undefined;
  };
  const user = userEvent.setup();
  // Add Module, then pick the module from the list.
  const pickModule = async () => {
    await user.click(screen.getByRole('button', { name: 'Add Module' }));
    moduleList()?.getModule.emit({ id: 'mod1', name: 'web server' });
    await view.fixture.whenStable();
  };
  return {
    ...view,
    modulesApi,
    moduleScopesApi,
    designModulesApi,
    designModules,
    moduleList,
    addDialog,
    pickModule,
    user,
  };
}

const addResult: ModuleVariablesResult = {
  versionId: 'ver2',
  moduleName: 'web_server',
  versionName: 'v2',
  variableValues: [
    { name: 'size', value: 'large' },
    { name: 'zone', value: '' },
    { name: 'region', value: 'east' },
  ],
  changedVariables: ['size', 'zone'],
};

describe('DesignModulesComponent', () => {
  /**
   * Verifies: with canEdit, Add Module opens the module list; picking a module loads it and opens its variables for Add with a Terraform-safe default name and the design's variables and module outputs to pick from; Add creates the design module with the chosen version and only the changed, non-blank values, then closes the dialog and the list.
   * Interacts with: ModulesService.getAllModules and getModule, DesignsModulesService (stubs), real ModuleService, DesignModuleService and MatDialog, the module-variables stub's inputs and variablesSelected output.
   * Data: design d1 with module web (version v1, output ip) and variable region, plus variable other of design d9; module "web server" (versions v2, v1) picked; size changed to large, zone cleared, region unchanged; canEdit true.
   */
  it('adds a module to the design when canEdit is true', async () => {
    const {
      fixture,
      modulesApi,
      designModulesApi,
      designModules,
      moduleList,
      addDialog,
      pickModule,
    } = await renderDesignModules({ canEdit: true });

    expect(designModules().map((d) => d.canEdit())).toEqual([true]);
    await pickModule();

    expect(modulesApi.getModule).toHaveBeenCalledWith('mod1', 'p1');
    expect(designModulesApi.createDesignModule).not.toHaveBeenCalled();
    const dialog = addDialog();
    expect({
      selectedModule: dialog?.selectedModule(),
      name: dialog?.name(),
      readOnly: dialog?.readOnly(),
      requireChanges: dialog?.requireChanges(),
      requireValues: dialog?.requireValues(),
      submitButtonText: dialog?.submitButtonText(),
    }).toEqual({
      selectedModule: pickedModule,
      name: 'web_server',
      readOnly: false,
      requireChanges: false,
      requireValues: true,
      submitButtonText: 'Add',
    });
    expect(dialog?.variables()).toEqual([
      { id: 'v1', designId: 'd1', name: 'region', terraform: 'var.region' },
    ]);
    expect(dialog?.outputs()).toEqual([
      {
        designModuleName: 'web',
        name: 'ip',
        terraform: '${module.web.ip}',
      },
    ]);

    dialog?.variablesSelected.emit(addResult);
    await fixture.whenStable();
    fixture.detectChanges();

    expect(designModulesApi.createDesignModule).toHaveBeenCalledWith({
      designId: 'd1',
      moduleId: 'mod1',
      name: 'web_server',
      moduleVersion: 'v2',
      values: [{ name: 'size', value: 'large' }],
    });
    expect(addDialog()).toBeUndefined();
    expect(moduleList()).toBeUndefined();
    expect(designModules()).toHaveLength(1);
  });

  /**
   * Verifies: the default name is numbered when a module of this design already has it, and names in other designs are ignored.
   * Interacts with: the real DesignModuleQuery, the module-variables stub's name input.
   * Data: design d1 holds web_server; design d9 holds web_server_2; module "web server" picked; canEdit true.
   */
  it('numbers the default name when the design already uses it', async () => {
    const { addDialog, pickModule } = await renderDesignModules({
      canEdit: true,
      stored: [
        {
          id: 'dm1',
          designId: 'd1',
          moduleId: 'mod1',
          name: 'web_server',
          values: [],
        },
        {
          id: 'dm9',
          designId: 'd9',
          moduleId: 'mod1',
          name: 'web_server_2',
          values: [],
        },
      ],
    });

    await pickModule();

    expect(addDialog()?.name()).toBe('web_server_2');
  });

  /**
   * Verifies: picking a module that has no versions opens no dialog and creates nothing.
   * Interacts with: ModulesService.getModule (stub), DesignsModulesService.createDesignModule (stub).
   * Data: module "web server" with no versions picked; canEdit true.
   */
  it('opens no add dialog for a module without versions', async () => {
    const { modulesApi, designModulesApi, moduleList, addDialog, pickModule } =
      await renderDesignModules({
        canEdit: true,
        picked: { ...pickedModule, versions: [] },
      });

    await pickModule();

    expect(modulesApi.getModule).toHaveBeenCalledWith('mod1', 'p1');
    expect(addDialog()).toBeUndefined();
    expect(moduleList()).toBeDefined();
    expect(designModulesApi.createDesignModule).not.toHaveBeenCalled();
  });

  /**
   * Verifies: cancelling the add dialog closes it without creating a module and leaves the module list open.
   * Interacts with: the module-variables stub's variablesSelected output (null), DesignsModulesService.createDesignModule (stub).
   * Data: module "web server" picked, then cancelled; canEdit true.
   */
  it('closes the add dialog without adding when it is cancelled', async () => {
    const { fixture, designModulesApi, moduleList, addDialog, pickModule } =
      await renderDesignModules({ canEdit: true });

    await pickModule();
    expect(addDialog()).toBeDefined();
    addDialog()?.variablesSelected.emit(null);
    await fixture.whenStable();
    fixture.detectChanges();

    expect(addDialog()).toBeUndefined();
    expect(moduleList()).toBeDefined();
    expect(designModulesApi.createDesignModule).not.toHaveBeenCalled();
  });

  /**
   * Verifies: the add dialog shows saving while the module is created, and a failed create clears it and keeps the dialog open while the error escapes to the app's ErrorHandler.
   * Interacts with: DesignsModulesService.createDesignModule (stub; a Subject the test fails), the module-variables stub's isSaving input, captureUnhandledRxErrors.
   * Data: module "web server" picked and added; the create request fails; canEdit true.
   */
  it('clears saving when adding the module fails', async () => {
    const errors = captureUnhandledRxErrors();
    const request = new Subject<DesignModule>();
    const { fixture, addDialog, pickModule } = await renderDesignModules({
      canEdit: true,
      create: () => request,
    });

    await pickModule();
    addDialog()?.variablesSelected.emit(addResult);
    await fixture.whenStable();
    expect(addDialog()?.isSaving()).toBe(true);

    const failure = new Error('500');
    request.error(failure);
    await flush();
    await fixture.whenStable();

    expect(addDialog()?.isSaving()).toBe(false);
    // Escapes to the app's ErrorHandler (ErrorService), which shows it.
    expect(errors).toEqual([failure]);
  });

  /**
   * Verifies: when canEdit turns false while the module list is open, the list's Close button is disabled and a module picked from it opens its variables read-only, so it cannot be added.
   * Interacts with: the [readOnly]="!canEdit" binding on the add dialog, the module-variables stub's readOnly input, the real MatDialog.
   * Data: canEdit true, Add Module clicked, then canEdit set false (the live canEdit$ of the project); module "web server" picked.
   */
  it('opens the add dialog read-only when canEdit turns false', async () => {
    const { fixture, user, moduleList, addDialog } = await renderDesignModules({
      canEdit: true,
    });

    await user.click(screen.getByRole('button', { name: 'Add Module' }));
    fixture.componentRef.setInput('canEdit', false);
    fixture.detectChanges();
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled();
    moduleList()?.getModule.emit({ id: 'mod1', name: 'web server' });
    await fixture.whenStable();

    expect(addDialog()).toBeDefined();
    expect(addDialog()?.readOnly()).toBe(true);
  });

  /**
   * Verifies: without canEdit Add Module is disabled and every design module gets canEdit false.
   * Interacts with: the [disabled]="!canEdit" binding, the design-module stubs' canEdit inputs.
   * Data: design d1 with module web; canEdit false.
   */
  it('disables Add Module when canEdit is false', async () => {
    const { designModules } = await renderDesignModules({ canEdit: false });

    expect(screen.getByRole('button', { name: 'Add Module' })).toBeDisabled();
    expect(designModules().map((d) => d.canEdit())).toEqual([false]);
  });

  /**
   * Verifies: the Modules are listed for the Design's project, and Add Module offers only those: not a Module another page left in the store, nor one the Design already uses.
   * Interacts with: ModulesService.getAllModules (stub), the real ModuleService and ModuleStore, the module list stub's modules input.
   * Data: project p1 may use mod1; the store also holds mod9 (another page) and mod2 (used by the Design).
   */
  it('offers only the modules listed for the project', async () => {
    const { fixture, modulesApi, moduleList, user } = await renderDesignModules(
      {
        canEdit: true,
        used: [{ id: 'mod2', name: 'old', path: 'sei/old' }],
        inStore: [{ id: 'mod9', name: 'other', path: 'sei/other' }],
      },
    );

    expect(modulesApi.getAllModules).toHaveBeenCalledWith(
      false,
      true,
      false,
      undefined,
      'p1',
    );
    // The Design's own Modules are listed with the project too, which is what the API checks.
    expect(modulesApi.getAllModules).toHaveBeenCalledWith(
      false,
      true,
      false,
      'd1',
      'p1',
    );
    await user.click(screen.getByRole('button', { name: 'Add Module' }));
    await fixture.whenStable();

    expect(TestBed.inject(ModuleStore).getValue().ids).toHaveLength(3);
    expect(
      moduleList()
        ?.modules()
        .map((x) => x.id),
    ).toEqual(['mod1']);
  });

  /**
   * Verifies: a Module the Design uses outside what the project may use is marked, one inside is not, and each gets the project for its own lookups.
   * Interacts with: ModuleScopesService.getProjectModuleScopes (stub), the design module stubs' inputs.
   * Data: project p1 limited to g; modules g/web and sei/old.
   */
  it('marks the modules outside what the project may use', async () => {
    const { fixture, moduleScopesApi, designModules } =
      await renderDesignModules({
        canEdit: true,
        used: [{ id: 'mod2', name: 'old', path: 'sei/old' }],
        stored: [
          { id: 'dm1', designId: 'd1', moduleId: 'mod1', name: 'web' },
          { id: 'dm2', designId: 'd1', moduleId: 'mod2', name: 'old' },
        ],
        access: () =>
          of({ restricted: true, paths: ['g'], sharedSources: ['stock'] }),
      });
    await fixture.whenStable();

    expect(moduleScopesApi.getProjectModuleScopes).toHaveBeenCalledWith('p1');
    expect(
      designModules().map((d) => [
        d.designModule().name,
        d.outsideAccess(),
        d.projectId(),
      ]),
    ).toEqual([
      ['old', true, 'p1'],
      ['web', false, 'p1'],
    ]);
  });

  /**
   * Verifies: when what the project may use can't be read, the Design is shown with no marks and no error.
   * Interacts with: ModuleScopesService.getProjectModuleScopes (stub, failing).
   * Data: module sei/old in the Design.
   */
  it('marks nothing when the project access cannot be read', async () => {
    const errors = captureUnhandledRxErrors();
    const { designModules } = await renderDesignModules({
      canEdit: true,
      used: [{ id: 'mod2', name: 'old', path: 'sei/old' }],
      stored: [{ id: 'dm2', designId: 'd1', moduleId: 'mod2', name: 'old' }],
      access: () => throwError(() => new Error('not found')),
    });
    await flush();

    expect(designModules().map((d) => d.outsideAccess())).toEqual([false]);
    expect(errors).toEqual([]);
  });

  /**
   * Verifies: listing the Design's Modules keeps the versions a lookup already loaded, which an open form uses.
   * Interacts with: ModulesService.getAllModules (stub), the real ModuleService and ModuleStore, the design module stub's module input.
   * Data: mod1 in the store with v1; the API lists it for the Design with versions null, as it does.
   */
  it("keeps loaded versions when the Design's modules are listed", async () => {
    const listed = new Subject<Module[]>();
    const { fixture, designModules } = await renderDesignModules({
      canEdit: true,
      usedList: listed,
    });
    TestBed.inject(ModuleStore).upsertMany([
      {
        id: 'mod1',
        name: 'web server',
        versions: [{ id: 'ver1', name: 'v1' }],
      },
    ]);

    listed.next([
      { id: 'mod1', name: 'web server', path: 'g/web', versions: null },
    ]);
    fixture.detectChanges();

    expect(designModules()[0].module()?.versions).toEqual([
      { id: 'ver1', name: 'v1' },
    ]);
  });
});
