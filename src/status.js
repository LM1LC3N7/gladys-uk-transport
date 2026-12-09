// -----------------------------------------------------------------------------
// The status line of the Configuration screen (pure): what the integration
// does and, first, what the user has to do next. `connected` is true only
// while at least one created device can be read.
// -----------------------------------------------------------------------------

import { ATTRIBUTION } from './constants.js';

const pad = (n) => String(n).padStart(2, '0');

/**
 * @param {{
 *   credentials: string, refused: boolean, configured: number,
 *   invalid: string[], ignored: string[], created: number, waiting: number,
 *   storeState: string, used: number, limit: number, budgetFullUntil: string | null,
 *   accountPause: { kind: string, until: string } | null,
 *   outage: { count: number, all: boolean, why?: { en: string, fr: string } },
 *   intervalMinutes: number, activeNow: boolean, activeFrom: number, activeTo: number,
 *   perDay: number,
 * }} s
 * @returns {{ connected: boolean, message: { en: string, fr: string } }}
 */
export function describeStatus(s) {
  const say = (connected, en, fr) => ({ connected, message: { en, fr } });

  if (s.credentials === 'missing') {
    return say(
      false,
      'Enter your TransportAPI app_id and app_key (free plan at developer.transportapi.com), then save.',
      'Saisissez votre app_id et votre app_key TransportAPI (offre gratuite sur developer.transportapi.com), puis enregistrez.',
    );
  }
  if (s.credentials === 'id_missing' || s.credentials === 'key_missing') {
    const what = s.credentials === 'id_missing' ? 'app_id' : 'app_key';
    return say(
      false,
      `The ${what} is missing: TransportAPI needs both the app_id and the app_key.`,
      `Il manque l’${what} : TransportAPI demande l’app_id et l’app_key.`,
    );
  }
  if (s.credentials === 'invalid') {
    return say(
      false,
      'The app_id or app_key contains a space or an invalid character: copy them again from your TransportAPI account.',
      'L’app_id ou l’app_key contient une espace ou un caractère invalide : recopiez-les depuis votre compte TransportAPI.',
    );
  }
  if (s.refused) {
    return say(
      false,
      'TransportAPI refused the app_id / app_key (HTTP 401, or 403 "Authorisation failed"). Check them in your TransportAPI account and save them again: nothing is sent until then (the "Refresh now" button tries once).',
      'TransportAPI a refusé l’app_id / app_key (HTTP 401, ou 403 « Authorisation failed »). Vérifiez-les dans votre compte TransportAPI et enregistrez-les à nouveau : rien n’est envoyé d’ici là (le bouton « Actualiser » fait un essai).',
    );
  }
  const notes = { en: [], fr: [] };
  const note = (en, fr) => {
    notes.en.push(en);
    notes.fr.push(fr);
  };
  if (s.invalid.length) {
    note(`Not understood: ${s.invalid.join(', ')}.`, `Non compris : ${s.invalid.join(', ')}.`);
  }
  if (s.ignored.length) {
    note(
      `Ignored (5 at most): ${s.ignored.join(', ')}.`,
      `Ignorés (5 au plus) : ${s.ignored.join(', ')}.`,
    );
  }
  if (s.storeState !== 'ok') {
    note(
      'The state file in /data cannot be read: at most 2 requests a day per start of the integration until it can.',
      'Le fichier d’état de /data est illisible : 2 requêtes par jour et par démarrage de l’intégration au plus en attendant.',
    );
  }
  const tail = (lang) => (notes[lang].length ? ` ${notes[lang].join(' ')}` : '');

  if (s.configured === 0) {
    return say(
      false,
      `Type the stations or stops to watch (e.g. "EUS, bus:490000077E"); the Search button finds their codes.${tail('en')}`,
      `Tapez les gares ou arrêts à suivre (ex. « EUS, bus:490000077E ») ; le bouton Rechercher trouve leurs codes.${tail('fr')}`,
    );
  }
  if (s.created === 0) {
    return say(
      true,
      `Ready: ${s.waiting} device(s) to add. Open the "Discover" tab of this integration and press "Add".${tail('en')}`,
      `Prêt : ${s.waiting} appareil(s) à ajouter. Ouvrez l’onglet « Découverte » de cette intégration et cliquez sur « Ajouter ».${tail('fr')}`,
    );
  }
  if (s.accountPause) {
    const quota = s.accountPause.kind === 'quota';
    return say(
      false,
      `${quota ? 'TransportAPI says the usage limit of your plan is reached (HTTP 403)' : 'TransportAPI asks to slow down (HTTP 429)'}: next try at ${s.accountPause.until} (UK time). The devices show the last reading.${tail('en')}`,
      `${quota ? 'TransportAPI indique que la limite de votre offre est atteinte (HTTP 403)' : 'TransportAPI demande de ralentir (HTTP 429)'} : prochain essai à ${s.accountPause.until} (heure du Royaume-Uni). Les appareils montrent la dernière lecture.${tail('fr')}`,
    );
  }
  if (s.outage.count > 0) {
    const why = s.outage.why ?? {
      en: 'TransportAPI is not answering.',
      fr: 'TransportAPI ne répond pas.',
    };
    return say(
      !s.outage.all,
      `${why.en} ${s.outage.all ? 'Every device shows' : `${s.outage.count} device(s) show`} "Unknown" or 999 until the next good read.${tail('en')}`,
      `${why.fr} ${s.outage.all ? 'Tous les appareils affichent' : `${s.outage.count} appareil(s) affiche(nt)`} « Inconnu » ou 999 jusqu’à la prochaine bonne lecture.${tail('fr')}`,
    );
  }
  const waiting =
    s.waiting > 0
      ? {
          en: ` ${s.waiting} more device(s) to add in the "Discover" tab.`,
          fr: ` ${s.waiting} appareil(s) de plus à ajouter dans l’onglet « Découverte ».`,
        }
      : { en: '', fr: '' };
  const budget = `${s.used}/${s.limit}`;
  if (s.budgetFullUntil) {
    return say(
      true,
      `Daily budget used (${budget} requests in 24 h): next read about ${s.budgetFullUntil} (UK time).${waiting.en}${tail('en')} ${ATTRIBUTION}`,
      `Budget du jour épuisé (${budget} requêtes en 24 h) : prochaine lecture vers ${s.budgetFullUntil} (heure du Royaume-Uni).${waiting.fr}${tail('fr')} ${ATTRIBUTION}`,
    );
  }
  const hours = `${pad(s.activeFrom)}:00-${pad(s.activeTo % 24)}:00`;
  return say(
    true,
    `Connected. ${s.created} watched, read every ${s.intervalMinutes} min from ${hours} UK time (about ${s.perDay} requests a day, ${budget} used in 24 h).${s.activeNow ? '' : ' Outside the active hours now.'}${waiting.en}${tail('en')} ${ATTRIBUTION}`,
    `Connecté. ${s.created} suivi(s), lus toutes les ${s.intervalMinutes} min de ${hours} heure du Royaume-Uni (environ ${s.perDay} requêtes par jour, ${budget} utilisées en 24 h).${s.activeNow ? '' : ' Hors des heures actives en ce moment.'}${waiting.fr}${tail('fr')} ${ATTRIBUTION}`,
  );
}
