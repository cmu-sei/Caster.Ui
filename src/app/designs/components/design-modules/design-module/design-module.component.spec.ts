// Copyright 2026 Carnegie Mellon University. All Rights Reserved.
// Released under a MIT (SEI)-style license. See LICENSE.md in the project root for license information.

import { describe, it, expect, vi } from 'vitest';
import { Component, input, output } from '@angular/core';
import { By } from '@angular/platform-browser';
import { screen } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import { Observable, of, Subject, throwError } from 'rxjs';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { MatTooltipModule } from '@angular/material/tooltip';
import { CrucibleDialogService } from '@cmusei/crucible-common';
import { ModuleVariablesResult } from 'src/app/editor/component/module-variables/module-variables.models';
import {
  DesignModule,
  DesignsModulesService,
  EditDesignModuleCommand,
  Module,
  ModuleOutput,
  ModulesService,
  ModuleValue,
  Variable,
} from 'src/app/generated/caster-api';
import { ApiStub } from 'src/app/test-utils/api-stub';
import {
  captureUnhandledRxErrors,
  flush,
} from 'src/app/test-utils/unhandled-rx-errors';
import { dialogRefStub } from 'src/app/test-utils/dialog-refs';
import { renderComponent } from 'src/app/test-utils/render-component';
import { DesignModuleComponent } from './design-module.component';
import { ModuleOutputsComponent } from 'src/app/designs/components/module-outputs/module-outputs.component';
import { ModuleVariablesComponent } from 'src/app/editor/component/module-variables/module-variables.component';

@Component({
  selector: 'cas-module-variables',
  template: '',
})
class ModuleVariablesStub {
  readonly selectedModule = input<Module>(undefined);
  readonly readOnly = input<boolean>(undefined);
  readonly values = input<ModuleValue[]>(undefined);
  readonly name = input<string>(undefined);
  readonly selectedVersionName = input<string>(undefined);
  readonly variables = input<Variable[]>(undefined);
  readonly outputs = input<unknown[]>(undefined);
  readonly isSaving = input<boolean>(undefined);
  readonly requireValues = input<boolean>(undefined);
  readonly variablesSelected = output<ModuleVariablesResult>();
}

@Component({ selector: 'cas-module-outputs', template: '' })
class ModuleOutputsStub {
  readonly moduleName = input<string>(undefined);
  readonly outputs = input<ModuleOutput[]>(undefined);
}

const designModule: DesignModule = {
  id: 'dm1',
  designId: 'd1',
  moduleId: 'mod1',
  name: 'web',
  enabled: true,
  moduleVersion: 'v1',
  values: [],
};
const module: Module = {
  id: 'mod1',
  name: 'web server',
  versions: [{ name: 'v1', outputs: [] }],
};

async function renderDesignModule(
  canEdit: boolean,
  saveValues: () => Subject<DesignModule> = () => new Subject<DesignModule>(),
  saveEdit: () => Subject<DesignModule> = () => new Subject<DesignModule>(),
  shown: DesignModule = designModule,
  outsideAccess = false,
  getModule: () => Observable<Module> = () => of(structuredClone(module)),
  shownModule: Module = module,
) {
  const designModulesApi = {
    getDesignModule: vi.fn((_id: string) =>
      of<DesignModule>(structuredClone(designModule)),
    ),
    disableDesignModule: vi.fn((_id: string) =>
      of<DesignModule>({ ...designModule, enabled: false }),
    ),
    addOrUpdateValuesDesignModule: vi.fn(saveValues),
    editDesignModule: vi.fn((_id: string, _command?: EditDesignModuleCommand) =>
      saveEdit(),
    ),
  } satisfies ApiStub<DesignsModulesService>;
  const modulesApi = {
    getModule: vi.fn(getModule),
  } satisfies ApiStub<ModulesService>;
  const { dialogRef } = dialogRefStub<unknown, boolean>(false);
  const confirm = vi.fn(() => dialogRef);
  const view = await renderComponent(DesignModuleComponent, {
    childStubs: [
      { replace: ModuleVariablesComponent, with: ModuleVariablesStub },
      { replace: ModuleOutputsComponent, with: ModuleOutputsStub },
    ],
    imports: [MatCardModule, MatButtonModule, MatIconModule, MatTooltipModule],
    providers: [
      { provide: DesignsModulesService, useValue: designModulesApi },
      { provide: ModulesService, useValue: modulesApi },
      {
        provide: CrucibleDialogService,
        useValue: { confirm } satisfies Pick<CrucibleDialogService, 'confirm'>,
      },
    ],
    inputs: {
      designModule: shown,
      module: shownModule,
      projectId: 'p1',
      outsideAccess,
      canEdit,
    },
  });
  const variablesEditor = (): ModuleVariablesStub | undefined =>
    view.fixture.debugElement.query(By.directive(ModuleVariablesStub))
      ?.componentInstance;
  return {
    ...view,
    designModulesApi,
    modulesApi,
    variablesEditor,
    confirm,
    user: userEvent.setup(),
  };
}

describe('DesignModuleComponent', () => {
  /**
   * Verifies: with canEdit, Delete and Disable are enabled, Disable calls the API, and Edit opens the variables editor writable.
   * Interacts with: DesignsModulesService.disableDesignModule, getDesignModule and ModulesService.getModule (stubs), the module-variables stub's readOnly input.
   * Data: enabled design module web; canEdit true.
   */
  it('lets an editor disable and edit the module when canEdit is true', async () => {
    const { designModulesApi, variablesEditor, user } =
      await renderDesignModule(true);

    expect(screen.getByRole('button', { name: 'Delete' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Disable' }));
    expect(designModulesApi.disableDesignModule).toHaveBeenCalledWith('dm1');

    await user.click(screen.getByRole('button', { name: 'Edit' }));
    expect(variablesEditor()?.readOnly()).toBe(false);
    expect(variablesEditor()?.requireValues()).toBe(true);
  });

  /**
   * Verifies: a module holding placeholders names the variables to replace; one without shows nothing.
   * Interacts with: DesignModule.placeholders.
   * Data: web with template_name and node_name placeholders, then web with none.
   */
  it('names the placeholders still to replace', async () => {
    await renderDesignModule(false, undefined, undefined, {
      ...designModule,
      placeholders: ['template_name', 'node_name'],
    });
    expect(
      screen.getByText('Placeholders: template_name, node_name'),
    ).toBeVisible();
  });

  it('shows no placeholders for a complete module', async () => {
    await renderDesignModule(false);
    expect(screen.queryByText(/^Placeholders:/)).not.toBeInTheDocument();
  });

  /**
   * Verifies: without canEdit, Delete and Disable are disabled, and Edit opens the variables editor read-only.
   * Interacts with: the [disabled]="!canEdit" bindings, the module-variables stub's readOnly input.
   * Data: enabled design module web; canEdit false.
   */
  it('shows the module read-only when canEdit is false', async () => {
    const { variablesEditor, user } = await renderDesignModule(false);

    expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Disable' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Edit' }));
    expect(variablesEditor()?.readOnly()).toBe(true);
  });

  /**
   * Verifies: View Module Outputs loads the module and shows the outputs of the selected version.
   * Interacts with: ModulesService.getModule (stub), the module-outputs stub.
   * Data: module version v1 with no outputs; canEdit false.
   */
  it('shows the module outputs', async () => {
    const { fixture, user } = await renderDesignModule(false);

    await user.click(
      screen.getByRole('button', { name: 'View Module Outputs' }),
    );

    const outputs: ModuleOutputsStub = fixture.debugElement.query(
      By.directive(ModuleOutputsStub),
    ).componentInstance;
    expect(outputs.moduleName()).toBe('web');
    expect(outputs.outputs()).toEqual([]);
  });

  /**
   * Verifies: saving changed values shows saving on the variables editor until the request ends, and a failed save clears it while the error escapes to the app's ErrorHandler.
   * Interacts with: DesignsModulesService.addOrUpdateValuesDesignModule (stub; a Subject the test fails), the module-variables stub's isSaving input and variablesSelected output, captureUnhandledRxErrors.
   * Data: design module web, name and version unchanged, variable size changed; canEdit true.
   */
  it('clears saving when saving the values fails', async () => {
    const errors = captureUnhandledRxErrors();
    const request = new Subject<DesignModule>();
    const { fixture, designModulesApi, variablesEditor, user } =
      await renderDesignModule(true, () => request);

    await user.click(screen.getByRole('button', { name: 'Edit' }));
    variablesEditor()?.variablesSelected.emit({
      versionId: 'ver1',
      moduleName: 'web',
      versionName: 'v1',
      variableValues: [
        { name: 'size', value: 'large' },
        { name: 'zone', value: 'east' },
      ],
      changedVariables: ['size'],
    });
    fixture.detectChanges();

    expect(designModulesApi.addOrUpdateValuesDesignModule).toHaveBeenCalledWith(
      'dm1',
      { values: [{ name: 'size', value: 'large' }] },
    );
    expect(variablesEditor()?.isSaving()).toBe(true);

    const failure = new Error('500');
    request.error(failure);
    await flush();
    fixture.detectChanges();

    expect(variablesEditor()?.isSaving()).toBe(false);
    // Escapes to the app's ErrorHandler (ErrorService), which shows it.
    expect(errors).toEqual([failure]);
  });

  /**
   * Verifies: when the name or the version changed, saving sends editDesignModule exactly the module id, the version, the name and only the changed values (no design id), not addOrUpdateValues, and shows saving on the variables editor until the request completes.
   * Interacts with: DesignsModulesService.editDesignModule and addOrUpdateValuesDesignModule (stubs; edit is a Subject the test completes), the module-variables stub's isSaving input and variablesSelected output.
   * Data: design module web (design d1, module mod1, version v1); renamed to web_renamed at v1, or kept as web at v2; size changed, zone unchanged; canEdit true.
   */
  it.each([
    { label: 'a new name', moduleName: 'web_renamed', versionName: 'v1' },
    { label: 'a new version', moduleName: 'web', versionName: 'v2' },
  ])(
    'edits the design module with $label',
    async ({ moduleName, versionName }) => {
      const request = new Subject<DesignModule>();
      const { fixture, designModulesApi, variablesEditor, user } =
        await renderDesignModule(true, undefined, () => request);

      await user.click(screen.getByRole('button', { name: 'Edit' }));
      variablesEditor()?.variablesSelected.emit({
        versionId: 'ver1',
        moduleName,
        versionName,
        variableValues: [
          { name: 'size', value: 'large' },
          { name: 'zone', value: 'east' },
        ],
        changedVariables: ['size'],
      });
      fixture.detectChanges();

      expect(designModulesApi.editDesignModule).toHaveBeenCalledTimes(1);
      expect(designModulesApi.editDesignModule.mock.calls[0]).toStrictEqual([
        'dm1',
        {
          moduleId: 'mod1',
          moduleVersion: versionName,
          name: moduleName,
          values: [{ name: 'size', value: 'large' }],
        },
      ]);
      expect(
        designModulesApi.addOrUpdateValuesDesignModule,
      ).not.toHaveBeenCalled();
      expect(variablesEditor()?.isSaving()).toBe(true);

      request.next({ ...designModule, name: moduleName });
      request.complete();
      fixture.detectChanges();

      expect(variablesEditor()?.isSaving()).toBe(false);
    },
  );

  /**
   * Verifies: Delete asks "Delete Module" / "Are you sure that you want to delete <name>?" with a Delete button.
   * Interacts with: CrucibleDialogService.confirm (stub answering false).
   * Data: design module web; canEdit true.
   */
  it('confirms a delete with the standard wording', async () => {
    const { confirm, user } = await renderDesignModule(true);

    await user.click(screen.getByRole('button', { name: 'Delete' }));

    expect(confirm).toHaveBeenCalledWith({
      title: 'Delete Module',
      message: 'Are you sure that you want to delete web?',
      confirmText: 'Delete',
    });
  });

  /**
   * Verifies: Edit and View Module Outputs look the Module up for the Design's project.
   * Interacts with: ModulesService.getModule (stub), real ModuleService.
   * Data: design module web on mod1 in project p1.
   */
  it.each(['Edit', 'View Module Outputs'])(
    '%s looks the module up for the project',
    async (name) => {
      const { modulesApi, user } = await renderDesignModule(true);

      await user.click(screen.getByRole('button', { name }));

      expect(modulesApi.getModule).toHaveBeenCalledExactlyOnceWith(
        'mod1',
        'p1',
      );
    },
  );

  /**
   * Verifies: a Module outside the project's Module Scopes says so and can still be edited; one inside says nothing.
   * Interacts with: the outsideAccess input.
   * Data: design module web, outside then inside.
   */
  it('marks a module outside the project scopes', async () => {
    await renderDesignModule(true, undefined, undefined, undefined, true);

    expect(
      screen.getByText("Outside the project's Module Scopes"),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Edit' })).toBeEnabled();
  });

  it('does not mark a module inside the project scopes', async () => {
    await renderDesignModule(true);

    expect(
      screen.queryByText("Outside the project's Module Scopes"),
    ).not.toBeInTheDocument();
  });

  /**
   * Verifies: a failed first lookup reports its error, stops loading and closes the panel, which has nothing to show; the form would throw without versions.
   * Interacts with: ModulesService.getModule (stub, failing), loading$, the variables and outputs stubs.
   * Data: a card as a Design first lists it, its module with no versions; Edit, then View Module Outputs.
   */
  it.each(['Edit', 'View Module Outputs'])(
    '%s closes again when the first lookup fails',
    async (name) => {
      const error = new Error('boom');
      const errors = captureUnhandledRxErrors();
      const { fixture, user, variablesEditor } = await renderDesignModule(
        true,
        undefined,
        undefined,
        undefined,
        false,
        () => throwError(() => error),
        { ...module, versions: null },
      );
      const loading: boolean[] = [];
      fixture.componentInstance.loading$.subscribe((x) => loading.push(x));

      await user.click(screen.getByRole('button', { name }));
      await flush();
      fixture.detectChanges();

      expect(errors).toEqual([error]);
      expect(loading).toEqual([false, true, false]);
      expect(variablesEditor()).toBeUndefined();
      expect(
        fixture.debugElement.query(By.directive(ModuleOutputsStub)),
      ).toBeNull();
      expect(screen.getByRole('button', { name: 'Edit' })).toBeEnabled();
    },
  );

  /**
   * Verifies: with its data loaded, the form shows while a refresh is pending, and a failed refresh reports its error and keeps the form; a failed Outputs lookup closes the panel, as the outputs already here may be another version's.
   * Interacts with: ModulesService.getModule (Subject stub), the variables and outputs stubs.
   * Data: a card with its values and versions loaded; Edit, then View Module Outputs.
   */
  it('keeps the form open when a refresh fails, and closes the outputs', async () => {
    const error = new Error('boom');
    const errors = captureUnhandledRxErrors();
    const lookups: Subject<Module>[] = [];
    const { fixture, user, variablesEditor } = await renderDesignModule(
      true,
      undefined,
      undefined,
      undefined,
      false,
      () => {
        lookups.push(new Subject<Module>());
        return lookups.at(-1);
      },
    );

    await user.click(screen.getByRole('button', { name: 'Edit' }));
    expect(variablesEditor()).toBeDefined();
    lookups[0].error(error);
    await flush();
    fixture.detectChanges();
    expect(variablesEditor()).toBeDefined();

    fixture.componentInstance.toggleOutputs();
    fixture.detectChanges();
    expect(fixture.componentInstance.showOutputs).toBe(true);
    lookups[1].error(error);
    await flush();
    fixture.detectChanges();
    expect(
      fixture.debugElement.query(By.directive(ModuleOutputsStub)),
    ).toBeNull();
    expect(errors).toEqual([error, error]);
  });

  /**
   * Verifies: Edit replaces an Outputs lookup still in progress, so that one ending can't show the form before Edit's own lookup answers.
   * Interacts with: ModulesService.getModule (Subject stub), the variables stub.
   * Data: a module with no versions yet; View Module Outputs, then Edit, both unanswered.
   */
  it('drops a pending outputs lookup when Edit opens', async () => {
    const lookups: Subject<Module>[] = [];
    const { fixture, user, variablesEditor } = await renderDesignModule(
      true,
      undefined,
      undefined,
      undefined,
      false,
      () => {
        lookups.push(new Subject<Module>());
        return lookups.at(-1);
      },
      { ...module, versions: null },
    );
    const loading: boolean[] = [];
    fixture.componentInstance.loading$.subscribe((x) => loading.push(x));

    await user.click(
      screen.getByRole('button', { name: 'View Module Outputs' }),
    );
    await user.click(screen.getByRole('button', { name: 'Edit' }));

    expect(lookups.map((x) => x.observed)).toEqual([false, true]);
    expect(loading.at(-1)).toBe(true);
    expect(variablesEditor()).toBeUndefined();
  });

  /**
   * Verifies: closing the card cancels its lookup, so a late failure is not shown over the next screen.
   * Interacts with: ModulesService.getModule (Subject stub).
   * Data: View Module Outputs, unanswered.
   */
  it('cancels a pending lookup when the card closes', async () => {
    const pending = new Subject<Module>();
    const { fixture, user } = await renderDesignModule(
      true,
      undefined,
      undefined,
      undefined,
      false,
      () => pending,
    );
    await user.click(
      screen.getByRole('button', { name: 'View Module Outputs' }),
    );
    expect(pending.observed).toBe(true);

    fixture.destroy();

    expect(pending.observed).toBe(false);
  });
});
