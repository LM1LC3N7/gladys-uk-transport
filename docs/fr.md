# Transports du Royaume-Uni pour Gladys (non officiel)

Les départs en direct des gares et arrêts de bus du Royaume-Uni dans Gladys,
via [TransportAPI](https://developer.transportapi.com/), avec votre propre
compte gratuit.

> Intégration non officielle, sans lien avec TransportAPI (Placr Ltd) ni avec
> aucun opérateur de trains ou de bus, et non approuvée par eux. TransportAPI
> est un nom commercial de Placr Ltd. Données : source: transportapi.com, et
> les sources citées sur sa [page Credits](https://www.transportapi.com/credits/).
>
> Jamais testée avec un vrai compte TransportAPI : développée et testée contre
> un faux serveur local construit d'après la documentation publique de
> TransportAPI.

## 1. Obtenir vos clés

1. Créez un compte gratuit sur
   [developer.transportapi.com](https://developer.transportapi.com/signup).
2. Ouvrez votre application et copiez son **app_id** et son **app_key**.

L'offre gratuite permet **30 requêtes par jour**. Chaque gare ou arrêt suivi
coûte une requête par lecture, et chaque recherche aussi.

## 2. Configurer

| Champ                      | Rôle                                                                                                                                                                                |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| app_id, app_key            | Vos identifiants TransportAPI. L'app_key est gardée par Gladys dans sa base, jamais réaffichée, envoyée seulement à TransportAPI (dans un en-tête de requête, jamais dans une URL). |
| Gares et arrêts            | 5 au plus, séparés par des virgules (voir ci-dessous).                                                                                                                              |
| Départs listés             | 1 à 5 départs dans le texte « Prochains départs ».                                                                                                                                  |
| Intervalle minimal         | 60 min par défaut ; allongé pour que la journée tienne dans le budget.                                                                                                              |
| Requêtes permises par jour | 30 avec l'offre gratuite ; à augmenter seulement si votre offre le permet.                                                                                                          |
| Actif de / jusqu'à         | Heures du Royaume-Uni avec lectures automatiques (6 à 23 par défaut ; 22 à 6 passe minuit).                                                                                         |

Entrées du champ des gares et arrêts :

- `EUS` : London Euston, tous les trains (code de gare de 3 lettres) ;
- `EUS@MAN` : les trains d'Euston qui desservent Manchester Piccadilly ;
- `bus:490000077E` : un arrêt de bus (son code ATCO) ;
- `bus:490000077E@73|N73` : seulement les lignes 73 et N73 ;
- `EUS@MAN:Trajet` : le texte après le dernier `:` nomme l'appareil.

Le bouton **Rechercher une gare ou un arrêt** liste les codes trouvés (une
requête ; une fois par minute au plus).

Enregistrez, puis ouvrez l'onglet **Découverte** et ajoutez les appareils.

## 3. Appareils

| Fonctionnalité                  | Valeur                                                             |
| ------------------------------- | ------------------------------------------------------------------ |
| Prochain départ (min)           | Minutes avant le prochain départ non supprimé.                     |
| Retard du prochain départ (min) | Son retard (négatif : en avance).                                  |
| Prochain départ                 | Heure, ligne ou opérateur, destination, quai, heure prévue.        |
| Prochains départs               | Les prochains départs, les supprimés marqués.                      |
| Données                         | Heure de lecture du tableau (heure du Royaume-Uni) et attribution. |

**999 veut dire inconnu** : pas encore de lecture, identifiants refusés,
source en panne, lecture de plus de 6 h, ou plus aucun départ dans la dernière
lecture ; les textes disent lequel. Un retard vaut 999 quand le tableau n'a
pas d'information en temps réel pour ce départ (il n'est jamais affiché 0).

Le compte à rebours avance chaque minute sans requête : il est calculé à
partir des heures de départ de la dernière lecture.

## 4. Le budget du jour

- Chaque requête (lectures, recherches, échecs, délais dépassés) est comptée
  sur 24 h glissantes dans `/data`, avant son départ, et n'est jamais rendue.
- Les lectures automatiques s'arrêtent 4 requêtes avant la limite du jour (moins
  sous une limite de 20, aucune sous 5) : cette réserve est laissée aux boutons.
- L'intervalle de chaque appareil est celui configuré, allongé pour que tous
  les appareils, lus pendant les heures actives, tiennent : avec 30 par jour
  et 6 à 23 h, un appareil est lu toutes les 60 min, deux toutes les 79 min,
  trois toutes les 118 min.
- Un redémarrage ne relit pas avant la fin de l'intervalle depuis le dernier
  essai.
- Si `/data` est illisible ou non inscriptible, 2 requêtes par 24 h au plus
  partent en attendant, comptées en mémoire : soit 2 par démarrage de
  l'intégration (un conteneur qui redémarre en boucle en envoie 2 à chaque
  démarrage). Un fichier illisible n'est jamais écrasé (un fichier corrompu
  est mis de côté après 24 h).
- Le compteur de 24 h est gardé dans `/data` en dates de l'horloge de l'hôte :
  si cette horloge recule puis revient à l'heure entre deux démarrages,
  quelques requêtes de plus que la limite peuvent partir ce jour-là. Une
  pause relue au démarrage ne dure jamais plus de 6 h.
- **Actualiser** lit tous les appareils d'un coup, une fois par 15 minutes au
  plus, dans le budget.

## 5. Erreurs

| Réponse                                                        | Ce que fait l'intégration                                                                                                                                                                                                    |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 401, ou 403 « Authorisation failed » / `application_not_found` | Identifiants refusés (TransportAPI répond ce 403 à des identifiants inconnus) : aucune requête automatique tant que vous n'en enregistrez pas d'autres ; le bouton « Actualiser » fait un essai, et un succès lève le refus. |
| tout autre 403                                                 | Limite de l'offre : tout le compte se met en pause (1 h, doublée jusqu'à 6 h, ou le `Retry-After`).                                                                                                                          |
| 429                                                            | Trop rapide : tout le compte se met en pause (1 min doublée, ou le `Retry-After`, 6 h au plus).                                                                                                                              |
| 5xx, délai dépassé, réponse illisible                          | Cette gare ou cet arrêt se met en pause (5 min, doublées jusqu'à 6 h) ; après 3 échecs ou 5 minutes, il affiche « Inconnu » / 999 jusqu'à la prochaine bonne lecture. Les autres appareils continuent.                       |
| 404, 400, 422                                                  | Code inconnu ou mal formé : cet appareil se met en pause 1 h (doublée).                                                                                                                                                      |

Un refus (401 ou ce 403) lors d'une recherche n'est pas pris pour un refus des identifiants.
Une panne reste affichée après un enregistrement de la configuration ou une reconnexion, jusqu'à une bonne lecture.

## 6. Limites

- Les heures sont celles du Royaume-Uni.
- Trains : une gare desservie par entrée. Bus : filtre sur le nom de ligne.
- Les départs au-delà de la fenêtre de 2 heures de TransportAPI ne sont pas
  listés.
- TransportAPI peut modifier ou arrêter son offre gratuite (préavis de 30
  jours dans ses conditions).
