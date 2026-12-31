import type { RoomBuffers } from "./buffers";

/**
 * Pure transfer predicate for RCL 5+ Energy Links:
 * Fires a teleport whenever the sender has >= 700 energy (minimizing cooldown overhead) or
 * >= 400 energy while the receiver is nearly empty, provided cooldown is 0.
 */
export function shouldTransferLink(
  senderEnergy: number,
  senderCooldown: number,
  receiverFreeCapacity: number,
): boolean {
  if (senderCooldown > 0 || receiverFreeCapacity < 200) return false;
  return senderEnergy >= 700 || (senderEnergy >= 400 && receiverFreeCapacity >= 600);
}

/** Teleports harvested energy from Source Links directly to the Controller Link in 1 tick (3% fee). */
export function runLinks(buffers: RoomBuffers): void {
  const receiver = buffers.controllerLink;
  if (!receiver) return;

  for (const sender of buffers.sourceLinks.values()) {
    const senderEnergy = sender.store.getUsedCapacity(RESOURCE_ENERGY);
    const receiverFree = receiver.store.getFreeCapacity(RESOURCE_ENERGY);
    if (shouldTransferLink(senderEnergy, sender.cooldown, receiverFree)) {
      sender.transferEnergy(receiver);
    }
  }
}
