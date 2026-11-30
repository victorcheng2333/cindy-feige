import { isModelVisible, visibleModelUnion } from '@cindy/model-providers';
import { readImRuntimePorts } from '../im/shared/runtimePorts.js';
import { hookModelProviderName } from './modelProviderName.js';
import { selectableHarnesses } from '../maker-host/harness-preferences-store.js';

export async function listHookAgentModels() {
  const ports = readImRuntimePorts();
  const providers = await ports.listProviders(true);
  const visibility = await ports.prepareModelVisibility();
  const maker = ports.maker();
  // IM /model 卡与应用内选择器同口径:只列这台电脑上开着的 Harness(按敲指令那一刻现读)。
  return selectableHarnesses(maker.listAvailableAgents()).map(agentKind => {
    const models = visibleModelUnion(providers, agentKind, (providerId, model) =>
      isModelVisible(visibility(agentKind, providerId, model.id), model.defaultEnabled));
    return {
      agentKind,
      models: models.map(model => {
        const provider = hookModelProviderName(providers, agentKind, model.id);
        return {
          id: model.id,
          displayName: model.name,
          efforts: model.efforts,
          defaultEffort: model.defaultEffort,
          ...(model.group !== undefined && { group: model.group }),
          ...(provider !== undefined && { provider }),
        };
      }),
      permissionModes: maker.getCapabilities(agentKind).permissionModes
        .map(({ id, displayName }) => ({ id, displayName })),
    };
  });
}
