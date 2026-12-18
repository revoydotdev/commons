/**
 * Commons Directory Module — config-driven member directory over the identity port.
 * @license AGPL-3.0-or-later
 */

export function createDirectoryModule({ config = {}, identity } = {}) {
  if (!identity || typeof identity.listMembers !== 'function') {
    throw new Error('createDirectoryModule requires an identity adapter with listMembers()');
  }
  const siloPrefix = config?.policy?.siloPrefix || 'proj-';
  const hiddenSilos = new Set(config?.policy?.hiddenSilos || ['proj-superadmin']);

  function toProfile(member) {
    const groups = Array.isArray(member.groups) ? member.groups : [];
    const silos = groups
      .filter((g) => typeof g === 'string' && g.startsWith(siloPrefix) && !hiddenSilos.has(g))
      .map((g) => g.slice(siloPrefix.length));
    return {
      username: member.username,
      displayName: member.displayName || member.username,
      email: member.email,
      bio: member.bio || '',
      silos,
      groups,
    };
  }

  async function search({ query = '', silo = '' } = {}) {
    const members = await identity.listMembers();
    const q = String(query || '').trim().toLowerCase();
    const targetSilo = String(silo || '').trim().toLowerCase();

    return members
      .map(toProfile)
      .filter((p) => {
        if (targetSilo && !p.silos.some((s) => s.toLowerCase() === targetSilo)) {
          return false;
        }
        if (!q) return true;
        const hay = `${p.username} ${p.displayName} ${p.email} ${p.bio} ${p.silos.join(' ')}`.toLowerCase();
        return hay.includes(q);
      });
  }

  async function getProfile(username) {
    const target = String(username || '').trim().toLowerCase();
    if (!target) return null;
    const members = await identity.listMembers();
    const found = members.find((m) => String(m.username || '').toLowerCase() === target);
    return found ? toProfile(found) : null;
  }

  return { search, getProfile };
}
