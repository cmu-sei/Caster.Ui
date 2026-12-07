// Copyright 2021 Carnegie Mellon University. All Rights Reserved.
// Released under a MIT (SEI)-style license. See LICENSE.md in the project root for license information.

import { Injectable, inject } from '@angular/core';
import { MatSnackBar } from '@angular/material/snack-bar';
import { ComnAuthService, ComnSettingsService } from '@cmusei/crucible-common';
import * as signalR from '@microsoft/signalr';
import { Observable, Subject } from 'rxjs';
import { DesignModuleService } from 'src/app/designs/state/design-modules/design-module.service';
import { DesignService } from 'src/app/designs/state/design.service';
import { VariableService } from 'src/app/designs/state/variables/variables.service';
import { DirectoryService } from 'src/app/directories';
import { FileService } from 'src/app/files/state';
import {
  Design,
  DesignModule,
  Directory,
  EnvironmentSet,
  GroupMembership,
  ModelFile,
  Partition,
  Pool,
  ProjectEnvironmentSet,
  ProjectMembership,
  QueuePosition,
  Run,
  SystemRole,
  Variable,
  Vlan,
  Workspace,
} from 'src/app/generated/caster-api';
import { PartitionService } from 'src/app/vlans/state/partition/partition.service';
import { PoolService } from 'src/app/vlans/state/pool/pool.service';
import { VlanService } from 'src/app/vlans/state/vlan/vlan.service';
import { WorkspaceService } from 'src/app/workspace/state';
import { ProjectService } from '../../project/state';
import { RoleService } from 'src/app/roles/roles.service.service';
import { GroupMembershipService } from 'src/app/groups/group-membership.service';
import { ProjectMembershipService } from 'src/app/project/state/project-membership.service';
import { EnvironmentSetService } from 'src/app/environment-sets/environment-set.service';
import {
  PresenceState,
  ProjectPresenceService,
} from 'src/app/project/state/project-presence.service';

/**
 * A hub group or output stream the API took away from this connection because
 * the user's permissions changed. `id` is null for the admin pages' groups.
 */
export interface HubSubscription {
  kind:
    | 'Project'
    | 'ProjectAdmin'
    | 'Group'
    | 'Workspace'
    | 'Design'
    | 'WorkspacesAdmin'
    | 'VlansAdmin'
    | 'RolesAdmin'
    | 'EnvironmentSetsAdmin'
    | 'PlanOutput'
    | 'ApplyOutput';
  id: string | null;
}

/** The message a revoked output stream ends with, from the API's HubException. */
export const OUTPUT_ACCESS_REVOKED = 'no longer have access to this output';

@Injectable({
  providedIn: 'root',
})
export class SignalRService {
  private fileService = inject(FileService);
  private projectService = inject(ProjectService);
  private directoryService = inject(DirectoryService);
  private workspaceService = inject(WorkspaceService);
  private authService = inject(ComnAuthService);
  private settingsService = inject(ComnSettingsService);
  private designService = inject(DesignService);
  private variableService = inject(VariableService);
  private designModuleService = inject(DesignModuleService);
  private poolService = inject(PoolService);
  private partitionService = inject(PartitionService);
  private vlanService = inject(VlanService);
  private roleService = inject(RoleService);
  private groupMembershipService = inject(GroupMembershipService);
  private projectMembershipService = inject(ProjectMembershipService);
  private environmentSetService = inject(EnvironmentSetService);
  private snackBar = inject(MatSnackBar);
  private projectPresenceService = inject(ProjectPresenceService);

  private hubConnection: signalR.HubConnection;
  private projectId: string;
  private projectAdminId: string;
  private groupId: string;
  private workspaceIds = new Set<string>();
  private designIds = new Set<string>();
  private joinedWorkspacesAdmin = false;
  private joinedVlansAdmin = false;
  private joinedRolesAdmin = false;
  private joinedEnvironmentSetsAdmin = false;
  private connectionPromise: Promise<void> | undefined;
  // The project JoinProject was sent for, on this connection.
  private joinedProjectId: string | null = null;
  private readonly revoked = new Subject<HubSubscription[]>();

  /**
   * Subscriptions the API ended because the user lost access, for example on
   * removal from the project. They are not rejoined on reconnect.
   */
  public readonly subscriptionsRevoked$: Observable<HubSubscription[]> =
    this.revoked.asObservable();

  public startConnection(): Promise<void> {
    if (this.connectionPromise !== undefined) {
      return this.connectionPromise;
    }

    this.hubConnection = new signalR.HubConnectionBuilder()
      .withUrl(`${this.settingsService.settings.ApiUrl}/hubs/project`, {
        accessTokenFactory: () => {
          return this.authService.getAuthorizationToken();
        },
      })
      .withAutomaticReconnect(new RetryPolicy(60, 0, 5))
      .build();

    this.hubConnection.onreconnected(() => {
      this.joinedProjectId = null;
      this.JoinGroups();
    });

    // Presence is only as good as the connection; JoinProject refills it. Anyone who leaves while this
    // client is reconnecting would otherwise stay listed.
    const connectionLost = () => {
      this.joinedProjectId = null;
      this.projectPresenceService.clear();
    };
    this.hubConnection.onreconnecting(connectionLost);
    this.hubConnection.onclose(connectionLost);

    this.addHandlers();
    this.connectionPromise = this.hubConnection.start();
    this.connectionPromise.then((x) => this.JoinGroups());

    return this.connectionPromise;
  }

  private JoinGroups() {
    if (this.projectId) {
      this.joinProject(this.projectId);
    }

    if (this.groupId) {
      this.joinGroup(this.groupId);
    }

    if (this.workspaceIds.size > 0) {
      this.workspaceIds.forEach((x) => {
        if (this.hubConnection.state === signalR.HubConnectionState.Connected) {
          this.hubConnection.invoke('JoinWorkspace', x);
        }
      });
    }

    if (this.joinedWorkspacesAdmin) {
      this.joinWorkspacesAdmin();
    }

    if (this.designIds.size > 0) {
      this.designIds.forEach((x) => {
        if (this.hubConnection.state === signalR.HubConnectionState.Connected) {
          this.hubConnection.invoke('JoinDesign', x);
        }
      });
    }

    if (this.joinedVlansAdmin) {
      this.joinVlansAdmin();
    }

    if (this.joinedRolesAdmin) {
      this.joinRolesAdmin();
    }

    if (this.projectAdminId) {
      this.joinProjectAdmin(this.projectAdminId);
    }

    if (this.joinedEnvironmentSetsAdmin) {
      this.joinEnvironmentSetsAdmin();
    }
  }

  public joinProject(projectId: string) {
    if (this.projectId && this.projectId !== projectId) {
      this.leaveProject(this.projectId);
    }

    this.projectId = projectId;

    // Callers ask on every sidebar toggle or project update; once is enough until the connection restarts.
    if (
      this.joinedProjectId === projectId ||
      this.hubConnection.state !== signalR.HubConnectionState.Connected
    ) {
      return;
    }

    this.joinedProjectId = projectId;

    this.hubConnection.invoke('JoinProject', projectId).then(
      (state: PresenceState) => {
        this.projectPresenceService.apply(state, this.projectId);
      },
      (err) => {
        if (this.joinedProjectId === projectId) {
          this.joinedProjectId = null;
        }

        console.log(err);
      },
    );
  }

  public leaveProject(projectId: string) {
    this.projectId = null;
    this.joinedProjectId = null;
    this.projectPresenceService.clear();
    if (this.hubConnection?.state === signalR.HubConnectionState.Connected) {
      this.hubConnection
        .invoke('LeaveProject', projectId)
        .catch((err) => console.log(err));
    }
  }

  public joinProjectAdmin(projectId: string) {
    this.projectAdminId = projectId;

    if (this.hubConnection.state === signalR.HubConnectionState.Connected) {
      this.hubConnection.invoke('JoinProjectAdmin', projectId);
    }
  }

  public leaveProjectAdmin(projectId: string) {
    this.projectAdminId = null;
    if (this.hubConnection?.state === signalR.HubConnectionState.Connected) {
      this.hubConnection.invoke('LeaveProjectAdmin', projectId);
    }
  }

  public joinGroup(groupId: string) {
    this.groupId = groupId;

    if (this.hubConnection.state === signalR.HubConnectionState.Connected) {
      this.hubConnection.invoke('JoinGroup', groupId);
    }
  }

  public leaveGroup(groupId: string) {
    this.groupId = null;
    if (this.hubConnection?.state === signalR.HubConnectionState.Connected) {
      this.hubConnection.invoke('LeaveGroup', groupId);
    }
  }

  public joinWorkspace(workspaceId: string) {
    this.workspaceIds.add(workspaceId);

    if (this.hubConnection.state === signalR.HubConnectionState.Connected) {
      // Swallow rejection — a stale tab pointing at a deleted workspace will
      // surface a server error here on initial render; the tab is then pruned
      // from the UI state once directories finish loading.
      this.hubConnection
        .invoke('JoinWorkspace', workspaceId)
        .catch((err) => console.log(err));
    }
  }

  public leaveWorkspace(workspaceId: string) {
    this.workspaceIds.delete(workspaceId);
    if (this.hubConnection?.state === signalR.HubConnectionState.Connected) {
      this.hubConnection
        .invoke('LeaveWorkspace', workspaceId)
        .catch((err) => console.log(err));
    }
  }

  public joinWorkspacesAdmin() {
    this.joinedWorkspacesAdmin = true;

    if (this.hubConnection.state === signalR.HubConnectionState.Connected) {
      this.hubConnection.invoke('JoinWorkspacesAdmin');
    }
  }

  public leaveWorkspacesAdmin() {
    this.joinedWorkspacesAdmin = false;
    if (this.hubConnection?.state === signalR.HubConnectionState.Connected) {
      this.hubConnection.invoke('LeaveWorkspacesAdmin');
    }
  }

  public joinDesign(designId: string) {
    this.designIds.add(designId);

    if (this.hubConnection.state === signalR.HubConnectionState.Connected) {
      this.hubConnection.invoke('JoinDesign', designId);
    }
  }

  public leaveDesign(designId: string) {
    this.designIds.delete(designId);
    if (this.hubConnection?.state === signalR.HubConnectionState.Connected) {
      this.hubConnection.invoke('LeaveDesign', designId);
    }
  }

  public joinVlansAdmin() {
    this.joinedVlansAdmin = true;

    if (this.hubConnection.state === signalR.HubConnectionState.Connected) {
      this.hubConnection.invoke('JoinVlansAdmin');
    }
  }

  public leaveVlansAdmin() {
    this.joinedVlansAdmin = false;
    if (this.hubConnection?.state === signalR.HubConnectionState.Connected) {
      this.hubConnection.invoke('LeaveVlansAdmin');
    }
  }

  public joinRolesAdmin() {
    this.joinedRolesAdmin = true;

    if (this.hubConnection.state === signalR.HubConnectionState.Connected) {
      this.hubConnection.invoke('JoinRolesAdmin');
    }
  }

  public leaveRolesAdmin() {
    this.joinedRolesAdmin = false;
    if (this.hubConnection?.state === signalR.HubConnectionState.Connected) {
      this.hubConnection.invoke('LeaveRolesAdmin');
    }
  }

  public joinEnvironmentSetsAdmin() {
    this.joinedEnvironmentSetsAdmin = true;

    if (this.hubConnection.state === signalR.HubConnectionState.Connected) {
      this.hubConnection.invoke('JoinEnvironmentSetsAdmin');
    }
  }

  public leaveEnvironmentSetsAdmin() {
    this.joinedEnvironmentSetsAdmin = false;
    if (this.hubConnection?.state === signalR.HubConnectionState.Connected) {
      this.hubConnection.invoke('LeaveEnvironmentSetsAdmin');
    }
  }

  public streamPlanOutput(planId: string) {
    return this.hubConnection.stream('GetPlanOutput', planId);
  }

  public streamApplyOutput(applyId: string) {
    return this.hubConnection.stream('GetApplyOutput', applyId);
  }

  private addHandlers() {
    this.addFileHandlers();
    this.addDirectoryHandlers();
    this.addWorkspaceHandlers();
    this.addRunHandlers();
    this.addDesignHandlers();
    this.addVariableHandlers();
    this.addDesignModuleHandlers();
    this.addPoolHandlers();
    this.addPartitionHandlers();
    this.addVlanHandlers();
    this.addRoleHandlers();
    this.addGroupMembershipHandlers();
    this.addProjectMembershipHandlers();
    this.addEnvironmentSetHandlers();
    this.addPresenceHandlers();
    this.addAccessHandlers();
  }

  private addAccessHandlers() {
    this.hubConnection.on(
      'SubscriptionsRevoked',
      (subscriptions: HubSubscription[]) => {
        this.forget(subscriptions ?? []);
        this.revoked.next(subscriptions ?? []);
        this.noticeStaleView(subscriptions ?? []);
      },
    );
  }

  /**
   * A page other than the project page (a workspace, design, memberships or admin page) stops
   * getting updates when its subscription is revoked, so the user is told. The project page and
   * the run terminal say so themselves.
   */
  private noticeStaleView(subscriptions: HubSubscription[]) {
    const ownNotice: HubSubscription['kind'][] = [
      'Project',
      'PlanOutput',
      'ApplyOutput',
    ];

    if (
      subscriptions.length > 0 &&
      !subscriptions.some((x) => x.kind === 'Project') &&
      subscriptions.some((x) => !ownNotice.includes(x.kind))
    ) {
      this.snackBar.open(
        'You no longer have access to some of what this page shows, so it has stopped updating. Reload to see what you can still open.',
        'Dismiss',
        { duration: 8000, verticalPosition: 'top' },
      );
    }
  }

  /** Stops rejoining what the API took away; rejoining would be refused. */
  private forget(subscriptions: HubSubscription[]) {
    for (const { kind, id } of subscriptions) {
      switch (kind) {
        case 'Project':
          if (this.projectId === id) {
            this.projectId = null;
            this.joinedProjectId = null;
            this.projectPresenceService.clear();
          }
          break;
        case 'ProjectAdmin':
          if (this.projectAdminId === id) this.projectAdminId = null;
          break;
        case 'Group':
          if (this.groupId === id) this.groupId = null;
          break;
        case 'Workspace':
          this.workspaceIds.delete(id);
          break;
        case 'Design':
          this.designIds.delete(id);
          break;
        case 'WorkspacesAdmin':
          this.joinedWorkspacesAdmin = false;
          break;
        case 'VlansAdmin':
          this.joinedVlansAdmin = false;
          break;
        case 'RolesAdmin':
          this.joinedRolesAdmin = false;
          break;
        case 'EnvironmentSetsAdmin':
          this.joinedEnvironmentSetsAdmin = false;
          break;
      }
    }
  }

  private addFileHandlers() {
    this.hubConnection.on('FileCreated', (file: ModelFile) => {
      this.fileService.fileUpdated(file);
    });

    this.hubConnection.on('FileUpdated', (file: ModelFile) => {
      if (file.isDeleted) {
        this.projectService.closeTab(file.id);
        this.fileService.fileDeleted(file.id);
      } else {
        this.fileService.fileUpdated(file);
      }
    });

    this.hubConnection.on('FileDeleted', (fileId: string) => {
      this.projectService.closeTab(fileId);
      this.fileService.fileDeleted(fileId);
    });
  }

  private addDirectoryHandlers() {
    this.hubConnection.on('DirectoryCreated', (directory: Directory) => {
      this.directoryService.updated(directory);
    });

    this.hubConnection.on('DirectoryUpdated', (directory: Directory) => {
      this.directoryService.updated(directory);
    });

    this.hubConnection.on('DirectoryDeleted', (dirId: string) => {
      this.directoryService.deleted(dirId);
    });
  }

  private addWorkspaceHandlers() {
    this.hubConnection.on('WorkspaceCreated', (workspace: Workspace) => {
      this.workspaceService.updated(workspace);
    });

    this.hubConnection.on('WorkspaceUpdated', (workspace: Workspace) => {
      this.workspaceService.updated(workspace);
    });

    this.hubConnection.on('WorkspaceDeleted', (workspaceId: string) => {
      this.workspaceService.deleted(workspaceId);
    });

    this.hubConnection.on(
      'WorkspaceSettingsUpdated',
      (lockingEnabled: boolean) => {
        this.workspaceService.lockingEnabledUpdated(lockingEnabled);
      },
    );
  }

  private addRunHandlers() {
    this.hubConnection.on('RunCreated', (run: Run) => {
      this.workspaceService.runUpdated(run);
    });

    this.hubConnection.on('RunUpdated', (run: Run) => {
      this.workspaceService.runUpdated(run);
    });

    this.hubConnection.on(
      'RunQueuePositionUpdated',
      (position: QueuePosition) => {
        this.workspaceService.queuePositionUpdated(position);
      },
    );
  }

  private addDesignHandlers() {
    this.hubConnection.on('DesignCreated', (design: Design) => {
      this.designService.add(design);
    });

    this.hubConnection.on(
      'DesignUpdated',
      (design: Design, modifiedProperties: string[]) => {
        this.designService.update(
          design.id,
          this.getModified(design, modifiedProperties),
        );
      },
    );

    this.hubConnection.on('DesignDeleted', (id: string) => {
      this.designService.remove(id);
    });
  }

  private addVariableHandlers() {
    this.hubConnection.on('VariableCreated', (variable: Variable) => {
      this.variableService.add(variable);
    });

    this.hubConnection.on(
      'VariableUpdated',
      (variable: Variable, modifiedProperties: string[]) => {
        this.variableService.update(
          variable.id,
          this.getModified(variable, modifiedProperties),
        );
      },
    );

    this.hubConnection.on('VariableDeleted', (id: string) => {
      this.variableService.remove(id);
    });
  }

  private addDesignModuleHandlers() {
    this.hubConnection.on(
      'DesignModuleCreated',
      (designModule: DesignModule) => {
        this.designModuleService.add(designModule);
      },
    );

    this.hubConnection.on(
      'DesignModuleUpdated',
      (designModule: DesignModule, modifiedProperties: string[]) => {
        this.designModuleService.update(
          designModule.id,
          this.getModified(designModule, modifiedProperties),
        );
      },
    );

    this.hubConnection.on('DesignModuleDeleted', (id: string) => {
      this.designModuleService.remove(id);
    });
  }

  private addPoolHandlers() {
    this.hubConnection.on('PoolCreated', (pool: Pool) => {
      this.poolService.add(pool);
    });

    this.hubConnection.on(
      'PoolUpdated',
      (pool: Pool, modifiedProperties: string[]) => {
        this.poolService.update(
          pool.id,
          this.getModified(pool, modifiedProperties),
        );
      },
    );

    this.hubConnection.on('PoolDeleted', (id: string) => {
      this.poolService.remove(id);
    });
  }

  private addPartitionHandlers() {
    this.hubConnection.on('PartitionCreated', (partition: Partition) => {
      this.partitionService.add(partition);
    });

    this.hubConnection.on(
      'PartitionUpdated',
      (partition: Partition, modifiedProperties: string[]) => {
        this.partitionService.update(
          partition.id,
          this.getModified(partition, modifiedProperties),
        );
      },
    );

    this.hubConnection.on('PartitionDeleted', (id: string) => {
      this.partitionService.remove(id);
    });
  }

  private addVlanHandlers() {
    this.hubConnection.on('VlanCreated', (vlan: Vlan) => {
      this.vlanService.add(vlan);
    });

    this.hubConnection.on(
      'VlanUpdated',
      (vlan: Vlan, modifiedProperties: string[]) => {
        this.vlanService.update(
          vlan.id,
          this.getModified(vlan, modifiedProperties),
        );
      },
    );

    this.hubConnection.on('VlanDeleted', (id: string) => {
      this.vlanService.remove(id);
    });
  }

  private addRoleHandlers() {
    this.hubConnection.on('RoleCreated', (role: SystemRole) => {
      this.roleService.upsert(role.id, role);
    });

    this.hubConnection.on(
      'RoleUpdated',
      (role: SystemRole, modifiedProperties: string[]) => {
        this.roleService.upsert(
          role.id,
          this.getModified(role, modifiedProperties),
        );
      },
    );

    this.hubConnection.on('RoleDeleted', (id: string) => {
      this.roleService.remove(id);
    });
  }

  private addGroupMembershipHandlers() {
    this.hubConnection.on(
      'GroupMembershipCreated',
      (membership: GroupMembership) => {
        this.groupMembershipService.upsert(membership.id, membership);
      },
    );

    this.hubConnection.on(
      'GroupMembershipUpdated',
      (membership: GroupMembership, modifiedProperties: string[]) => {
        this.groupMembershipService.upsert(
          membership.id,
          this.getModified(membership, modifiedProperties),
        );
      },
    );

    this.hubConnection.on('GroupMembershipDeleted', (id: string) => {
      this.groupMembershipService.remove(id);
    });
  }

  private addProjectMembershipHandlers() {
    this.hubConnection.on(
      'ProjectMembershipCreated',
      (membership: ProjectMembership) => {
        this.projectMembershipService.upsert(membership.id, membership);
      },
    );

    this.hubConnection.on(
      'ProjectMembershipUpdated',
      (membership: ProjectMembership, modifiedProperties: string[]) => {
        this.projectMembershipService.upsert(
          membership.id,
          this.getModified(membership, modifiedProperties),
        );
      },
    );

    this.hubConnection.on('ProjectMembershipDeleted', (id: string) => {
      this.projectMembershipService.remove(id);
    });
  }

  private addEnvironmentSetHandlers() {
    this.hubConnection.on('EnvironmentSetCreated', (set: EnvironmentSet) => {
      this.environmentSetService.upsert(set);
    });

    this.hubConnection.on('EnvironmentSetUpdated', (set: EnvironmentSet) => {
      this.environmentSetService.upsert(set);
    });

    this.hubConnection.on('EnvironmentSetDeleted', (id: string) => {
      this.environmentSetService.remove(id);
    });

    this.hubConnection.on(
      'ProjectEnvironmentSetsUpdated',
      (projectId: string, sets: ProjectEnvironmentSet[]) => {
        this.environmentSetService.projectSetsUpdated(projectId, sets);
      },
    );
  }

  private addPresenceHandlers() {
    this.hubConnection.on('PresenceChanged', (state: PresenceState) => {
      this.projectPresenceService.apply(state, this.projectId);
    });
  }

  private getModified(entity: any, modifiedProperties: string[]): any {
    if (modifiedProperties == null) {
      return entity;
    }

    const retVal = {};
    modifiedProperties.forEach((x) => {
      const prop = this.titleToCamelCase(x);
      retVal[prop] = entity[prop];
    });

    return retVal;
  }

  private titleToCamelCase(str: string) {
    let retVal = str;

    if (str && str.length > 1) {
      retVal = str[0].toLocaleLowerCase() + str.substring(1);
    }

    return retVal;
  }
}

class RetryPolicy {
  constructor(
    private maxSeconds: number,
    private minJitterSeconds: number,
    private maxJitterSeconds: number,
  ) {}

  nextRetryDelayInMilliseconds(
    retryContext: signalR.RetryContext,
  ): number | null {
    let nextRetrySeconds = Math.pow(2, retryContext.previousRetryCount + 1);

    if (nextRetrySeconds > this.maxSeconds) {
      nextRetrySeconds = this.maxSeconds;
    }

    nextRetrySeconds +=
      Math.floor(
        Math.random() * (this.maxJitterSeconds - this.minJitterSeconds + 1),
      ) + this.minJitterSeconds; // Add Jitter

    return nextRetrySeconds * 1000;
  }
}
