import type { ChannelOfferedToReaders, ChannelService } from '@bookorbit/types'

import { offeredServices, serviceDefinition } from '../services'

/** One card to start a channel with. */
export interface ChannelChoice {
  service: ChannelService
  /** The shared channel a reader's one would use. */
  shared: ChannelOfferedToReaders | null
}

export interface ChannelChoiceGroup {
  id: 'phoneAndChat' | 'everythingElse' | 'sharedByServer' | 'ownAccount'
  choices: ChannelChoice[]
}

/** Two shared channels can be of one service. */
export const choiceKey = ({ service, shared }: ChannelChoice): string => (shared ? `${service}-${shared.channelId}` : service)

const present = (groups: ChannelChoiceGroup[]) => groups.filter(({ choices }) => choices.length > 0)
const ownChoices = (services: readonly ChannelService[]): ChannelChoice[] => services.map((service) => ({ service, shared: null }))

export function sharedChoices(services: readonly ChannelService[]): ChannelChoiceGroup[] {
  return present(
    (['phoneAndChat', 'everythingElse'] as const).map((id) => ({
      id,
      choices: ownChoices(services.filter((service) => serviceDefinition(service)?.group === id)),
    })),
  )
}

/** First what an admin has set up already, since it asks for less. */
export function personalChoices(services: readonly ChannelService[], offered: readonly ChannelOfferedToReaders[]): ChannelChoiceGroup[] {
  return present([
    {
      id: 'sharedByServer',
      choices: offeredServices(offered.map(({ service }) => service))
        .filter((service) => serviceDefinition(service)?.sharing)
        .flatMap((service) => offered.filter((shared) => shared.service === service).map((shared) => ({ service, shared }))),
    },
    { id: 'ownAccount', choices: ownChoices(services) },
  ])
}
