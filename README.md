# mini-factory

mini-factory surveille un dépôt GitHub et lance un agent de code sur chaque issue ou pull request qui correspond à une loop. Le programme tient en 480 lignes de TypeScript environ, écrites pour être lues et modifiées pendant une formation. Il réutilise les paquets de [usine](https://docs.usine.dev) : le format des loops, la lecture de GitHub et le lancement des agents sont ceux du produit complet.

Ce dépôt est un support de cours. Il n'est pas maintenu comme un produit et ses dépendances pointent sur une version précise de usine.

## Fonctionnement

À chaque cycle, mini-factory exécute quatre étapes :

| Étape | Action | Code |
| --- | --- | --- |
| poll | Demande à GitHub les issues et pull requests modifiées. | `src/main.ts`, `src/github.ts` |
| match | Évalue le `trigger` de chaque loop sur chaque élément modifié. | `src/main.ts` |
| claim | Applique `labels.on_start`, ce qui empêche le cycle suivant de relancer le même élément. | `src/main.ts` |
| run | Crée un dossier de travail, remplit le prompt, lance l'agent, puis applique les labels de fin. | `src/run.ts`, `src/checkout.ts` |

Il n'y a ni serveur, ni base de données, ni GitHub App. L'état est dans les labels sur GitHub et dans le dossier `.factory`.

## Prérequis

- Node.js 22.18 ou plus récent.
- `git` et la [GitHub CLI](https://cli.github.com) connectée à votre compte : `gh auth status` doit réussir.
- [Claude Code](https://claude.com/claude-code) installé et connecté : la commande `claude` doit démarrer sans demander de connexion.
- Un dépôt GitHub de test sur lequel vous avez le droit d'écrire. N'utilisez pas un dépôt de production.

## Installation

1. Clonez le dépôt et installez les dépendances :

   ```sh
   git clone https://github.com/basaltbytes/mini-factory.git
   cd mini-factory
   npm install
   ```

2. Dans `factory/usine.yaml`, remplacez les deux occurrences de `YOUR_ORG/YOUR_REPO` par votre dépôt de test, par exemple `octocat/bac-a-sable`.

3. Créez le label qui déclenche la première loop :

   ```sh
   gh label create ready-for-agent --repo octocat/bac-a-sable
   ```

   mini-factory crée les autres labels quand il les applique.

## Démarrage

```sh
npm start
```

Le programme affiche le dépôt surveillé, les loops chargées et un avertissement, puis attend votre confirmation. Dans un autre terminal, créez une issue avec le label :

```sh
gh issue create --repo octocat/bac-a-sable \
  --title "Ajouter un fichier CONTRIBUTING.md" \
  --body "Le fichier contient une phrase : les contributions passent par une pull request." \
  --label ready-for-agent
```

Au cycle suivant, le terminal de mini-factory affiche le déroulement :

```
08:34:43 #4 main/implement-issue matches "Ajouter un fichier CONTRIBUTING.md"
08:34:45   #4 on_start: labels are now [agent-working]
08:34:46 #4 main/implement-issue started   claude sonnet
08:34:46   folder .factory/worktrees/implement-issue-4-083445
08:34:46   log    .factory/logs/implement-issue-4-083445.log
08:35:07 #4 main/implement-issue finished  22 s   It adds `CONTRIBUTING.md` ...
08:35:08   #4 outcome pull-request-opened: labels are now []
08:35:20 #5 main/review-pr matches "Add CONTRIBUTING.md"
08:35:22   #5 on_start: labels are now [agent-reviewing]
08:35:23 #5 main/review-pr started   claude sonnet
08:35:36 #5 main/review-pr finished  14 s   I found no issues in PR #5 ...
08:35:37   #5 outcome approved: labels are now [agent-approved]
```

`Ctrl-C` arrête le programme.

## Options

Les options se placent après `--` :

```sh
npm start -- --parallel 2 --every 30
```

| Option | Effet | Valeur par défaut |
| --- | --- | --- |
| `--parallel <n>` | Nombre de runs en même temps. Les autres attendent leur tour. | `1` |
| `--every <secondes>` | Intervalle entre deux cycles. | `15` |
| `--factory <dossier>` | Dossier qui contient `usine.yaml`, les agents et les loops. | `factory` |
| `--once` | Exécute un seul cycle, attend la fin des runs, puis s'arrête. | désactivé |
| `--yes` | Démarre sans demander de confirmation. | désactivé |

Avec `--parallel 1`, le terminal affiche aussi le texte et les commandes de l'agent pendant le run. Avec une valeur supérieure, il n'affiche qu'une ligne par événement ; le détail est dans les fichiers de log.

## Suivi d'un run

Chaque run a son dossier de travail et son fichier de log, tous deux nommés d'après la loop, le numéro de l'élément et l'heure de départ.

- **Pendant le run** : `tail -f .factory/logs/implement-issue-4-083445.log` affiche le texte de l'agent et ses appels d'outils.
- **Après le run** : la session de l'agent est une session Claude Code ordinaire. Pour la rouvrir et poser une question à l'agent :

  ```sh
  cd .factory/worktrees/implement-issue-4-083445 && claude --continue
  ```

Un dossier de travail est un worktree git d'un clone que mini-factory garde dans `.factory/repos`. Deux agents ne modifient donc jamais le même dossier, et votre propre clone du dépôt n'est pas utilisé. Les dossiers restent sur le disque après le run ; mini-factory en supprime un seulement quand un run suivant a besoin de sa branche.

## Loops fournies

Une loop est un fichier Markdown dans `factory/projects/main/loops/`. L'en-tête YAML déclare le déclencheur, l'agent et les changements de labels ; le corps est le prompt, dans lequel `{{ item.title }}` est remplacé par le titre de l'issue ou de la pull request.

| Loop | Déclencheur | Travail de l'agent | Labels |
| --- | --- | --- | --- |
| `implement-issue` | Issue ouverte avec `ready-for-agent`, sans pull request ouverte qui la ferme. | Crée une branche, implémente l'issue, ouvre une pull request. | Remplace `ready-for-agent` par `agent-working` au départ, retire `agent-working` à la fin. |
| `review-pr` | Pull request ouverte, hors brouillon, sans label de revue. | Lit le diff et publie un commentaire de revue. | Ajoute `agent-reviewing` au départ, puis `agent-approved` ou `agent-changes-requested` selon le résultat. |

Les deux loops s'enchaînent sans se connaître : la pull request ouverte par la première correspond au déclencheur de la seconde.

Pour ajouter une loop, créez un fichier dans le même dossier. La [référence des loops](https://docs.usine.dev/reference/configuration/loops/) décrit tous les champs. Les agents sont dans `factory/agents/` : un fichier par agent, avec le modèle dans l'en-tête et les consignes permanentes dans le corps.

## Structure du dépôt

```
factory/                  configuration, au format de usine
  usine.yaml              dépôts surveillés et labels
  agents/                 developer.md, reviewer.md
  projects/main/loops/    implement-issue.md, review-pr.md
src/
  main.ts                 boucle poll, match, claim
  run.ts                  un run : dossier, prompt, agent, labels de fin
  checkout.ts             clone et worktrees git
  github.ts               accès à GitHub avec votre connexion gh
  log.ts                  affichage
  clean.ts                suppression des dossiers de run
.factory/                 créé au premier démarrage, ignoré par git
```

## Différences avec usine

mini-factory ignore ces champs si une loop les déclare : `approval`, `ci`, `labels.on_green` et les déclencheurs `schedule`. Il n'a pas d'interface web, pas d'historique des runs et pas de reprise après un arrêt : un run interrompu par `Ctrl-C` est perdu, et son issue garde le label posé au départ.

Une même loop démarre au plus trois fois sur le même élément ; il faut ensuite redémarrer le programme. Cette limite arrête une loop dont le déclencheur reste vrai après chaque run.

Le dossier `factory/` se charge tel quel dans usine. Le [quickstart](https://docs.usine.dev/get-started/quickstart/) explique comment passer au produit complet.

## Sécurité

Les agents s'exécutent sans demande de permission et avec votre connexion GitHub. Ils peuvent lancer n'importe quelle commande sur votre machine et pousser sur tous les dépôts auxquels vous avez accès en écriture. Le texte d'une issue fait partie du prompt : ne surveillez pas un dépôt où des inconnus peuvent créer des issues.

## Nettoyage

```sh
npm run clean
```

Cette commande supprime les dossiers de run et les logs. Les clones dans `.factory/repos` sont conservés. Les branches et pull requests créées par les agents restent sur GitHub.
