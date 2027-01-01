// French copy · the «Funktionen & Hilfe» overlay.
// The `fr` overlay of the help part (../help.ts); the German base is ../de/help.ts.

import type { HelpCopy } from '../help'
import type { Localizable } from '../index'

export const helpCopy: Localizable<HelpCopy> = {
  helpText: {
    title: 'Que fait KP Front ?',
    contents: 'Sommaire',
    close: 'Fermer',
    sections: [
      {
        id: 'ueberblick', title: 'Aperçu', icon: 'info',
        blocks: [
          { kind: 'intro' },
          { kind: 'sub', text: 'Les espaces de travail (barre de gauche)', only: 'wide' },
          { kind: 'sub', text: 'Les espaces de travail (barre du bas)', only: 'phone' },
          { kind: 'list', only: 'wide', items: [
            '**Carte** – la carte tactique avec symboles, lignes, surfaces et les couches des réseaux.',
            '**Modules** – les plans de l’objet de cette intervention, chaque module dans son propre champ avec son nom (p. ex. «Module 1», «Module 2/3»).',
            '**Tableau** – la surface vierge pour les croquis et les pages de formulaire du corps, aussi sans plan d’objet.',
            '**Bâtiment** – d’abord le choix du bâtiment sur la carte, ensuite sa pile d’étages.',
            '**Checklist** – listes de contrôle d’intervention à dérouler.',
            '**Équipes** – surveillance des équipes engagées avec temps et pression, avec ou sans ARI.',
            '**Présence** – qui est engagé, avec heures et remarque ; aussi des invités hors de la liste du personnel.',
            '**Matériel** – ce qui a été engagé, depuis le catalogue ou saisi librement.',
            '**Rapport** – le rapport d’intervention : un formulaire prérempli, complété tout au long de l’intervention – établi en PDF ou imprimé.',
          ] },
          { kind: 'list', only: 'phone', items: [
            '**Carte** – la carte tactique avec symboles, lignes, surfaces et les couches des réseaux.',
            '**Plans** – le tableau, les modules de l’objet de cette intervention et le bâtiment avec ses étages.',
            '**Checklist** – listes de contrôle d’intervention à dérouler.',
            '**Équipes** – surveillance des équipes engagées avec temps et pression, avec ou sans ARI.',
            '**Présence** (via **Rapport**) – qui est engagé, avec heures et remarque ; aussi des invités hors de la liste du personnel.',
            '**Matériel** (via **Rapport**) – ce qui a été engagé, depuis le catalogue ou saisi librement.',
            '**Rapport** – le rapport d’intervention : un formulaire prérempli, complété tout au long de l’intervention – établi en PDF ou imprimé.',
          ] },
          { kind: 'note', text: 'Principe directeur : utilisable à 3 h du matin, après six mois sans entraînement. Reconnaître plutôt que retenir, utilisable avec des gants et hors ligne.' },
        ],
      },
      {
        id: 'anmelden', title: 'Connexion et rôles', icon: 'lock',
        blocks: [
          { kind: 'lead', text: 'On se connecte une fois par appareil : **Qui es-tu ?** montre les comptes du corps – toucher le sien, saisir le **NIP**, **Se connecter**.' },
          { kind: 'list', items: [
            'La connexion reste sur l’appareil ; chaque ouverture de l’app la prolonge. **Déconnexion** (dans le menu) demande d’abord confirmation.',
            'Sans réseau, pas de connexion possible – mais un appareil connecté ouvre aussi hors ligne les interventions enregistrées, et un **Éditeur** peut y en ouvrir une nouvelle.',
            'NIP oublié, nouveau compte nécessaire ? C’est **l’administration** qui s’en charge – dans l’app elle-même, on ne peut pas changer de NIP.',
            'Là où le corps l’a mis en place, **Se connecter avec Microsoft** fonctionne aussi.',
          ] },
          { kind: 'sub', text: 'Rôles' },
          { kind: 'list', items: [
            '**Éditeur** – tout : carte, plans, équipes, journal, rapport ; ouvrir et partager des interventions.',
            '**Chef d’intervention** – voit tout et écrit présence, matériel, checklists, rapport, données d’intervention et journal ; clôt et rouvre. Carte, plans et équipes restent en lecture.',
            '**Observateur** – lecture seule.',
            'Ce qu’un rôle n’a pas le droit de faire n’apparaît tout simplement pas – pas de bouton grisé. En haut figure alors **Consultation**, et le menu dit pourquoi. Quel compte a quel rôle, l’administration le décide.',
          ] },
        ],
      },
      {
        id: 'karte-objekte', title: 'Carte & objets – sans intervention', icon: 'pin',
        blocks: [
          { kind: 'lead', text: 'Sans intervention ouverte, KP Front arrive ici : la carte du corps avec tous ses objets, pour consulter et préparer. Ce n’est pas une intervention – mesurer, marquer et consulter se fait sur cet appareil seulement, et rien n’en est enregistré.' },
          { kind: 'sub', text: 'Recherche et objets' },
          { kind: 'list', items: [
            'Le champ en haut cherche des **adresses et des objets**. Un résultat ouvre ses informations : dangers, hydrantes à proximité et les **plans d’objet**. Des coordonnées saisies (LV95, LV03 ou WGS84) y posent un point.',
            'Chaque objet est entouré sur la carte avec ses bâtiments et porte son nom ; le toucher l’ouvre. Toucher un autre bâtiment montre ce que le registre en sait.',
            'Les plans de l’objet choisi se trouvent dans la barre de gauche et s’ouvrent dans le même lecteur de plans qu’en intervention – en lecture seule. Le bouton en bas à gauche ramène à l’objet.',
          ], only: 'wide' },
          { kind: 'list', items: [
            'La recherche en haut à droite trouve des **adresses et des objets**. Un résultat ouvre ses informations : dangers, hydrantes à proximité et les **plans d’objet**. Des coordonnées saisies (LV95, LV03 ou WGS84) y posent un point.',
            'Chaque objet est entouré sur la carte avec ses bâtiments et porte son nom ; le toucher l’ouvre. Toucher un autre bâtiment montre ce que le registre en sait.',
            'Les plans sont des lignes dans les informations de l’objet et s’ouvrent dans le même lecteur de plans qu’en intervention – en lecture seule. «Retour» en bas ramène à la carte.',
          ], only: 'phone' },
          { kind: 'list', items: [
            '**Visite d’objet** et **Signaler** dans les informations lancent la saisie, là où le corps l’a mise en place.',
          ] },
          { kind: 'sub', text: 'Outils' },
          { kind: 'list', items: [
            '**Poser un point** – un point avec son adresse et ses coordonnées (LV95 + WGS84) à copier. Un appui long sur la carte libre en pose un aussi.',
            '**Mesurer** – distance ou surface.',
            '**Matières dangereuses** – saisir le numéro UN : les indications ADR/ERG et les distances en cercles autour du point choisi.',
            '**Couches** – conduites, hydrantes, radar météo et les données de la station ; un réglage propre, indépendant de toute intervention.',
            '**Checklist** – les checklists et modes d’emploi d’appareils du corps à lire, avec leur propre recherche.',
          ] },
          { kind: 'list', only: 'keyboard', items: [
            'Au clavier : tous les raccourcis de cette vue sous **Raccourcis clavier** › «Carte & objets».',
          ] },
          { kind: 'note', text: 'Quand une intervention est en cours, elle figure dans la barre en haut – en rouge, ou hachurée avec le mot «Exercice» pour un exercice – et un toucher l’ouvre. Une alarme est affichée, mais jamais ouverte d’elle-même.' },
        ],
      },
      {
        id: 'einsatz', title: 'Gérer les interventions', icon: 'swap',
        blocks: [
          { kind: 'lead', text: 'Tout se trouve dans le **Menu** en haut à gauche – en intervention il porte le nom de l’intervention, sur «Carte & objets» l’emblème du corps.' },
          { kind: 'list', items: [
            'Tout en haut, l’intervention ouverte : **Modifier** (les données d’intervention), **Transmettre**, **Présenter** et **Clore** – son nombre compte les indications obligatoires qui manquent encore au rapport.',
            'En dessous, les autres interventions en cours – un toucher change d’intervention. S’il y en a plusieurs, l’intervention en haut de «Carte & objets» affiche un **+N** ; pendant une intervention, le bouton du menu porte un point rouge quand une nouvelle alarme attend ou qu’une autre intervention a une alarme PR, et un point gris quand une autre intervention réelle est simplement en cours.',
            '**Nouvelle alarme** – une alarme reçue qui n’est pas encore une intervention : **Ouvrir** l’ouvre. Le **✕** masque seulement le message sur cet appareil ; sous **Interventions** elle reste listée avec la cloche jusqu’à ce que quelqu’un l’ouvre. Une **Alarme mise à jour** masquée revient avec **Afficher** dans le menu de l’intervention.',
            '**Ouvrir une intervention** – une intervention à la main, sans alarme. La première question est **Réel | Exercice**, ensuite le lieu (objet, adresse, coordonnées ou sur la carte) et le mot-clé. Ce qui est à moitié saisi reste, même si l’app se recharge. Cela marche aussi sans réseau (voir «Multi-appareils et hors ligne»).',
            '**Toutes les interventions** – aussi les clôturées : un toucher ouvre en lecture, **Rouvrir** pour compléter.',
            '**Quitter l’intervention** – retour à la carte ; l’intervention continue.',
            '**Clore** clôt l’intervention en cours – le même dialogue que dans le rapport, avec la même liste de ce qui reste ouvert. Sans PDF ni impression terminée, **Rapport pas encore établi** y figure ; avec un rapport établi avant un ajout, **Rapport de … – avant l’ajout**. **Clore quand même** reste possible.',
          ] },
          { kind: 'sub', text: 'Exercice' },
          { kind: 'list', items: [
            'Un exercice est une intervention comme une autre – tout fonctionne pareil. Il ne compte pas dans la statistique des interventions et figure hachuré avec le mot «Exercice» dans la barre.',
            'Ouvrir : **Ouvrir une intervention** › **Exercice** – le bouton s’appelle alors **Ouvrir l’exercice**. Une intervention en cours devient exercice, ou l’inverse, via **Modifier**.',
            'Dans **Toutes les interventions**, on ne peut supprimer qu’un exercice clôturé qui en était un dès le départ. Les autres, seule l’administration les supprime.',
          ] },
        ],
      },
      {
        id: 'alarme', title: 'Alarmes sur cet appareil', icon: 'bell',
        blocks: [
          { kind: 'lead', text: 'S’il manque quelque chose pour l’alarme, c’est indiqué en haut de la carte, par exemple **Pas de connexion** ou **Alarme manquante**. Si rien n’y figure, tout est en ordre.' },
          { kind: 'list', items: [
            'Vérifiez les notifications dans **Réglages › Cet appareil**. Touchez **Alarme test** et verrouillez l’appareil : la notification arrive après 10 secondes. En mode silencieux, elle arrive sans son.',
            'Les **Éditeurs** reçoivent «Neuer Einsatz». La ligne **Compte** indique les restrictions pour les **Chefs d’intervention** et les **Observateurs**.',
            'Les alarmes **PR** (en retard, pression d’alarme, urgence) sonnent sur chaque appareil qui a l’intervention ouverte, avec n’importe quel compte.',
            '**Désactiver les notifications** les coupe sur cet appareil. Les alarmes restent actives dans l’app ouverte.',
          ] },
        ],
      },
      {
        id: 'navigation', title: 'Navigation et interface', icon: 'cursor',
        blocks: [
          { kind: 'lead', text: 'Trois zones fixes : la barre des espaces à gauche, la barre d’intervention en haut, la barre d’outils à droite.', only: 'wide' },
          { kind: 'lead', text: 'Deux barres en bas, une en haut : tout en bas la barre des espaces, au-dessus la barre d’outils, en haut la barre d’intervention.', only: 'phone' },
          { kind: 'sub', text: 'Barres du bas', only: 'phone' },
          { kind: 'list', only: 'phone', items: [
            'La **barre des espaces** tout en bas a cinq cases : Carte, Plans, Checklist, Équipes et Rapport. **Plans** et **Rapport** regroupent plusieurs pages (Rapport, Présence, Matériel) : le choix s’ouvre au premier appui dans une intervention, ensuite en touchant la case une seconde fois ou en la maintenant.',
            'Au-dessus, la **barre d’outils** de la carte ou du plan. **+** est l’unique porte vers tout ce qu’on y place.',
            'Un bouton qui ne porte qu’un symbole dit son nom quand on le **maintient appuyé**. Dans les **Réglages**, «Étiquettes des barres» écrit les mots dessous en permanence.',
          ] },
          { kind: 'sub', text: 'Barre de gauche', only: 'wide' },
          { kind: 'list', items: [
            'Au clavier et à la souris, les cases de la barre de gauche et de droite qui ont un raccourci portent leur lettre – de même «Journal» et «Entrée» en haut. Tous les raccourcis sont sous **Raccourcis clavier**.',
            'Tirer le bord droit de la barre la déplie avec les libellés ou la replie.',
          ], only: 'wide' },
          { kind: 'sub', text: 'Barre d’intervention (haut)' },
          { kind: 'list', items: [
            'À gauche, le nom de l’intervention avec le **Menu** (clore l’intervention, les autres interventions en cours, réglages, cette aide …) et l’**horloge d’intervention**.',
            'À droite la **Météo**, **Annuler/Rétablir**, **Journal** et **Entrée**.',
          ], only: 'wide' },
          { kind: 'list', only: 'phone', items: [
            'À gauche, le nom de l’intervention avec le **Menu** (clore l’intervention, les autres interventions en cours, réglages, cette aide …), à droite **Annuler** et le **Journal**.',
            'Le bouton en bas à droite est **Entrée**.',
          ] },
          { kind: 'list', items: [
            'Quand la page **Rapport** du Tableau porte une **Heure** sous «Rapport suivant», la barre d’intervention l’affiche à côté de l’horloge tant qu’il y a la place. Dans le **Menu**, elle figure toujours avec l’intervention ouverte.',
          ] },
          { kind: 'sub', text: 'Bandeau de messages' },
          { kind: 'list', items: [
            'En haut, près de la barre d’intervention, se trouve **un** bandeau pour tout ce qui est en attente et le reste jusqu’à ce que quelqu’un agisse : une équipe sous PR en retard, une nouvelle alarme, un rappel échu, des données d’alarme non vérifiées, une mise à jour prête. Chaque message est une ligne sous la précédente – plus de cartes qui se recouvrent.',
            'L’ordre est fixe, pas chronologique : d’abord la **PR**, puis l’**Alarme**, puis le **Rappel**. Ce qui attend quelqu’un passe toujours avant ce qui disparaît de soi-même.',
            'Seuls agissent les boutons libellés, la flèche, le **✕** et – si le message mène quelque part – son **titre**. Toucher la ligne ailleurs ne fait rien : lire ne doit pas être la même chose qu’agir. Si rien n’est en attente, le bandeau n’existe pas.',
            'Si le bandeau cache quelque chose, la **flèche** du premier message ou un balayage vers la barre d’intervention (vers le haut ; à côté de la barre, vers la gauche) range tous les messages dans **un** signe de la barre d’intervention. Un toucher dessus les ramène. L’alarme PR continue de sonner ; ce qui est nouveau ou devient plus urgent réapparaît en entier.',
          ] },
          { kind: 'sub', text: 'Barre d’outils (droite)', only: 'wide' },
          { kind: 'list', items: [
            'Les outils de dessin et de placement.',
            'En dessous, dans le coin en bas à droite, la **barre d’affichage** – toujours visible, même quand les outils défilent : sur la carte **Couches** et **Vues** (la boussole), sur le plan **Ajuster** et la flèche du nord ; avec une souris aussi **−** et **+**.',
          ], only: 'wide' },
          { kind: 'sub', text: 'Une page à côté de la carte', only: 'large' },
          { kind: 'list', only: 'large', items: [
            'Sur les écrans très larges (dès environ 2200 pixels), une page s’ouvre à gauche et la carte reste à côté, à droite. Tirer le bord entre les deux élargit ou rétrécit la page ; un double-clic dessus partage la place en deux moitiés.',
          ] },
        ],
      },
      {
        id: 'tastatur', title: 'Raccourcis clavier', icon: 'type', only: 'keyboard',
        blocks: [
          { kind: 'lead', text: 'Au clavier, tout est accessible sans souris. Les raccourcis ne font rien pendant la saisie dans un champ, ni derrière une fenêtre ouverte. Quand une case a une touche, sa lettre y est inscrite – dans les deux barres, dans la barre d’affichage en bas à droite et sur «Journal» et «Entrée» en haut.' },
          { kind: 'sub', text: 'Changer d’espace' },
          { kind: 'list', items: [
            'Les chiffres ouvrent le module de plan portant ce numéro – lesquels existent dépend des modules de ce corps : [[1]] module 1, [[2]] ou [[3]] le module «2/3», [[4]] module 4 …',
            '[[K]] Carte · [[C]] Checklist · [[A]] Équipes (A comme Atemschutz) · [[P]] Présence · [[M]] Matériel · [[R]] Rapport – chaque fois la première lettre du mot ALLEMAND, car c’est à lui que la touche est liée (Présence : P comme Personal).',
            '[[⌘]] [[[]] / [[⌘]] [[]]] parcourt tous les espaces un à un (y compris Tableau et Bâtiment, qui n’ont pas de numéro).',
          ] },
          { kind: 'sub', text: 'Outils (identiques sur la carte et le plan)' },
          { kind: 'list', items: [
            '[[V]] Sélection · [[W]] Multiple · [[S]] Symbole · [[L]] Ligne · [[F]] Surface · [[U]] Périmètre · [[N]] Note · [[T]] Équipe · [[D]] Mesurer.',
          ] },
          { kind: 'sub', text: 'Édition' },
          { kind: 'list', items: [
            '[[⌘]] [[Z]] Annuler · [[⌘]] [[⇧]] [[Z]] Rétablir · [[⌘]] [[D]] Dupliquer · [[⌫]] supprime la sélection.',
            '[[Esc]] revient d’un niveau par pression jusqu’à ce que la carte soit libre : Couches / Vues → un symbole en cours de pose, ou le relevé de coordonnées → l’outil → le panneau de note → la sélection – dans le même ordre sur les plans. Un menu, une carte ou une fenêtre par-dessus, [[Esc]] le ferme d’abord, seul. Dans un champ, [[Esc]] ne fait que quitter le champ et garde le texte saisi ; il ferme l’**Entrée** et garde son texte pour la prochaine fois.',
          ] },
          { kind: 'sub', text: 'Affichage et panneaux' },
          { kind: 'list', items: [
            '[[+]] / [[−]] Zoom · [[0]] Ajuster · [[G]] Ma position · [[X]] Relever les coordonnées (marche/arrêt). «Vers le nord» n’a pas de touche – c’est le rôle de la boussole, toujours visible et qui tourne avec la carte.',
            '[[J]] Journal · [[E]] Entrée · [[B]] Couches · [[⌘]] [[,]] Réglages · [[?]] cette aide.',
            'Sur le **tableau**, [[Pg↑]] / [[Pg↓]] feuillettent ses pages.',
          ] },
          { kind: 'sub', text: 'Carte & objets (sans intervention)' },
          { kind: 'list', items: [
            'Les mêmes touches là où la même chose existe : [[K]] Carte · [[C]] Checklist · les chiffres les modules de l’objet choisi · [[D]] Mesurer · [[B]] Couches · [[G]] Ma position · [[0]] Ajuster · [[+]] / [[−]] Zoom · [[⌘]] [[,]] Réglages · [[?]] cette aide.',
            'En plus, ce qui n’existe qu’ici : [[P]] Poser un point (P comme Punkt) · [[U]] Matières dangereuses (U comme numéro UN) · [[/]] ou [[⌘]] [[K]] la recherche.',
            '[[Esc]] revient pas à pas vers la carte : recherche → Vues → outil → plan ouvert → sélection.',
          ] },
        ],
      },
      {
        id: 'lage', title: 'Carte – la carte tactique', icon: 'map',
        blocks: [
          { kind: 'lead', text: 'La carte tactique par-dessus le fond de carte réel (zone d’intervention et environs).' },
          { kind: 'list', items: [
            '**Carte de base** (en haut du panneau des couches) change le fond : Carto, OpenStreetMap ou satellite.',
            '**Vues** – la boussole (en bas à droite, sur le téléphone dans la barre d’outils à côté de Couches) – propose **Vers le nord** (seulement si la carte est tournée), **Ajuster**, **Ma position**, **Relever les coordonnées** et les vues enregistrées ; sur le téléphone, **Ma position** est aussi un bouton rond sur la carte ; avec une souris, **−** et **+** se trouvent à côté. Lors du relevé, toucher la carte pour fixer un point (LV95 + WGS84). **Partager le point** l’envoie à un partenaire sous forme de lien – sans données d’intervention, sans login.',
            '**Météo** figure en continu dans la barre d’intervention : température, une flèche dans la direction où va le vent, et sa force – la direction de propagation d’un coup d’œil. Un toucher montre les rafales et la direction en degrés.',
            '**Véhicules** apparaissent en direct par GPS (nom + orientation), sa propre position sous forme de point bleu discret.',
            '**Info bâtiment** en bas à gauche indique les dangers du bâtiment sur le lieu d’intervention (⚠ gaz · PV) – le chiffre à côté compte les mesures immédiates – et ouvre sa fiche : dangers, **Mesures immédiates** et remarques en haut, les données des registres en dessous. À la première ouverture de l’intervention sur cet appareil, la fiche s’ouvre d’elle-même pour être lue – la carte reste utilisable. ✕ la ferme ; ensuite, la puce la rouvre. Un autre lieu ou objet avec du contenu l’affiche une nouvelle fois.',
            '**Personnes** – la puce apparaît dès qu’un symbole **Sauvetage** ou un poste de rassemblement est posé, sur la carte et sur chaque plan. Un toucher ouvre l’**Aperçu des personnes** : qui est disparu, enfermé ou sauvé, et combien se trouvent à chaque poste. Toucher une ligne montre le symbole.',
            '**Caserne** – la puce apparaît dès que la présence indique quelqu’un à la caserne. Elle les compte; un toucher montre les noms.',
          ] },
        ],
      },
      {
        id: 'ebenen', title: 'Couches et données', icon: 'layers',
        blocks: [
          { kind: 'lead', text: 'Via **Couches**, on affiche les données des réseaux et des dangers – classées par type.' },
          { kind: 'list', items: [
            '**Contenu** – Signes conventionnels, Véhicules, Traces des véhicules, Personnes (en direct), Croquis et notes : les contenus de l’intervention. Si Signes conventionnels, Véhicules ou Croquis et notes sont masqués, le bouton **Couches** porte un point.',
            '**Corps** – constructions souterraines (garages, abris, tunnels) de la mensuration officielle, en tirets dès le zoom rue ; affichées par défaut.',
            'Les couches disponibles dépendent des géodonnées de ce corps – aucune n’est fournie avec l’app. Courantes sont :',
            '**Eaux usées** – eaux sales/mixtes, eaux pluviales/propres, regards / grilles.',
            '**Gaz** – conduites.',
            '**Électricité** – lignes, installations PV.',
            '**Dangers** – crues, profondeur d’inondation.',
          ] },
          { kind: 'lead', text: 'Chaque couche peut être affichée/masquée et son opacité réglée.' },
          { kind: 'list', items: [
            'Le préchargement hors ligne se fait de lui-même – ce qui est prêt, **Réglages › Cet appareil** le dit (voir «Multi-appareils et hors ligne»).',
          ] },
          { kind: 'note', text: 'Les données des réseaux couvrent la zone d’intervention configurée et sont disponibles localement – elles fonctionnent aussi hors ligne.' },
        ],
      },
      {
        id: 'zeichnen', title: 'Dessin et symboles', icon: 'pen',
        blocks: [
          { kind: 'lead', text: 'Les outils de la carte – les mêmes sur le plan.' },
          { kind: 'list', items: [
            '**Symbole** – le signe conventionnel (FKS/VKF). Sélection rapide des symboles les plus courants ou recherche dans toute la bibliothèque. Toucher pour placer ; avec «Placer plusieurs», en poser plusieurs à la suite.',
            '**Formes** – dans la même fenêtre, après les dangers : **Flèche**, **Rectangle** et **Rotation** (avec porteur Héli ou TLF), pour tout ce qui n’a pas de signe conventionnel. La poignée fait pivoter ; sur le rectangle, des poignées propres tirent largeur et hauteur, sur la flèche l’extrémité fixe longueur et direction. Sur la flèche, **Barre d’arrêt** ajoute la barre en travers de la pointe – la limite de propagation : jusqu’ici, et arrêté là.',
            '**Sélection** – toucher des objets, les déplacer, les ajuster dans l’éditeur.',
            '**Multiple** – toucher **Sélection** une nouvelle fois pendant qu’elle est active : le bouton passe sur Multiple (icône et mot), et tirer un cadre sélectionne plusieurs symboles/dessins à la fois. Un nouveau toucher ramène à Sélection.',
            '**Ligne** – glisser (**Main levée**) ou toucher des points (**Points**, ✓ Terminé). Dans l’éditeur, d’abord l’**Extrémité** – flèche, flèche avec arrêt (limite de propagation), division (la conduite se divise) –, en dessous le **Type de ligne** : continue, tiretée, ligne d’arrêt, zone de largage. **Inverser le sens** place l’extrémité à l’autre bout sans déplacer la ligne.',
            '**Surface** – glisser le contour (**Main levée**) ou toucher les sommets et ✓ (**Points**) ; tirer les sommets, en insérer, maintenir l’un d’eux le retire.',
            '**Périmètre de sécurité** – glisser du centre vers le bord fixe le rayon en mètres (remplissage réglable).',
            '**Note** – texte libre directement sur la carte.',
            '**Équipe** – poser le marqueur d’une équipe : toucher et choisir l’équipe.',
            '**Mesurer** – distance (longueur + profil altimétrique) ou surface (aire + périmètre). Tirer les points pour déplacer, le **+** au milieu d’un segment pose un point intermédiaire, **maintenir appuyé** un point le supprime (à la souris : clic droit).',
            '**Point de mesure** – pour les mesures de gaz (CO, Ex, O₂, H₂S) à un endroit, sur la carte ou un étage : chercher «Point de mesure» dans la fenêtre des symboles, le poser, saisir les valeurs. Jaune = A1 (préalarme), rouge = A2 (alarme principale) ; une ancienne valeur porte son âge («18′»). **Mesures gaz** liste tous les points de mesure.',
            '**Transport d’eau** – sous le profil altimétrique d’une distance ou dans une conduite : choisir le Ø du tuyau, le débit, la source (hydrante, étang, pompe) et la pression d’entrée ; le graphique montre la pression le long de la conduite et place les pompes. **Mettre sur la carte comme conduite** garde le calcul ; sur une conduite, l’interrupteur **Pompes sur la carte** les dessine comme symboles.',
          ] },
          { kind: 'sub', text: 'Préréglages des symboles' },
          { kind: 'lead', text: 'Chaque symbole n’apporte que les réglages utiles : **Rotation** pour les symboles orientés (flèches, échelles, parois), **Nombre** quand plusieurs comptent, **Étage** ou une **Plage d’étages** (p. ex. escalier/ascenseur), **Propagation** pour les sinistres – plus les champs de saisie adaptés (p. ex. nom, substance, statut).' },
        ],
      },
      {
        id: 'wassertransport', title: 'Transport d’eau', icon: 'drop',
        blocks: [
          { kind: 'lead', text: 'Calcule une conduite de transport : quelle pression arrive où, et où les pompes doivent se trouver. Une **aide à la planification** – les sources des chiffres sont derrière le **ⓘ** de l’en-tête (AGV, FKS).' },
          { kind: 'sub', text: 'Dessiner la conduite' },
          { kind: 'list', items: [
            'Dessiner une **Ligne** le long de la route, **de la source jusqu’au lieu d’intervention** – l’eau va du premier au dernier point. Toucher la conduite (si son nom apparaît alors en bas : **Modifier**), ouvrir **Dimensions** et toucher **Calculer le transport d’eau** (nécessite le réseau ; un calcul enregistré s’ouvre aussi sans réseau – s’il manque le profil altimétrique, les chiffres sont estimés).',
            'Ou d’abord essayer : **Mesurer › Distance**, puis **Calculer le transport d’eau** sous le profil altimétrique. **Mettre sur la carte comme conduite** reprend la distance avec tout le calcul.',
            'Mauvais sens ? **⇄** dans l’en-tête l’inverse, le dessin reste. La lettre au début de la conduite (**H**, **É**, **P**) montre où est la source.',
          ] },
          { kind: 'sub', text: 'Source, eau, pression d’entrée' },
          { kind: 'list', items: [
            '**Ø du tuyau** – 55, 75, 2× 75 ou 110 mm (dans une conduite, la ligne **Tuyau**, là aussi 40 mm) ; la perte de charge vient de la table AGV.',
            '**Eau** – le débit qui doit arriver au bout (l/min). Choisir une proposition ou saisir une autre quantité.',
            '**Source** – hydrante, étang ou pompe. La **Pression d’entrée** est celle avec laquelle la conduite y commence : la pression statique à l’hydrante, la pression de sortie d’une pompe. Un étang n’en a pas – la première pompe se trouve à la source.',
          ] },
          { kind: 'sub', text: 'Lire le diagramme' },
          { kind: 'list', items: [
            'La ligne noire est la **pression** le long de la conduite, le **terrain** en dessous. Les bandes : vert **bon** au-dessus de 3 bar, jaune **juste** 2–3 bar, rouge **trop peu** sous 2 bar.',
            'Les points **P1**, **P2** … sont les pompes – placées automatiquement là où la pression tombe à 2 bar (FKS : une pompe a besoin d’au moins 2 bar de pression d’entrée). Sur la carte, elles portent les mêmes noms.',
            'Survoler le diagramme ou le toucher du doigt montre la pression à cet endroit – le point correspondant apparaît sur la carte.',
            'En dessous, **montée/descente** et **Pression à l’arrivée**. **Tuyaux** indique la réserve à part, p. ex. «34 + 3 de réserve × 20 m».',
          ] },
          { kind: 'sub', text: 'Déplacer les pompes' },
          { kind: 'list', items: [
            'Toucher une pompe montre où elle se trouve, sa **Pression d’entrée** et sa **Pression de sortie** (réglable avec **−**/**+**).',
            '**Glisser** une pompe – latéralement dans le diagramme ou le long de la conduite sur la carte – la fixe à cet endroit («à la main») ; les pompes suivantes sont recalculées. Ensuite apparaît **Toutes les pompes automatiques**, qui remet tout à zéro.',
            '**Pompes sur la carte** dessine les pompes comme motopompes sur la carte et sur le croquis imprimé. Toucher une pompe sur la carte ouvre la conduite avec les **Dimensions** ouvertes.',
          ] },
          { kind: 'sub', text: 'Avertissements' },
          { kind: 'list', items: [
            '**Pompe 1 : pression d’entrée sous 2 bar** – une pompe placée à la main est trop loin ; la rapprocher de la source ou **Toutes les pompes automatiques**. **Pas de pression** : plus aucune eau n’y arrive.',
            '**Plus que d’habitude** – beaucoup de pompes ; à côté, combien il en faudrait avec un autre Ø de tuyau.',
            '**Calculé sans profil altimétrique** – une conduite obtient son profil altimétrique en ligne auprès de swisstopo dès que ses **Dimensions** sont ouvertes ou qu’elle dessine ses pompes, et l’appareil le garde jusqu’à 30 jours. Un tracé jamais chargé en ligne – dessiné ou déplacé hors ligne, par exemple – ou situé hors de Suisse n’en a pas : le transport d’eau est alors calculé sans pente, et les chiffres sont estimés.',
            '**Hors de la table AGV** – le débit par tuyau dépasse la table ; là aussi, les chiffres sont estimés.',
            'Un avertissement de pompe est noté une fois dans le **journal** quand il apparaît, et figure ainsi au rapport.',
          ] },
        ],
      },
      {
        id: 'plan', title: 'Plan – modules et bâtiments', icon: 'doc',
        blocks: [
          { kind: 'lead', text: 'Une surface de travail par objet par-dessus les plans de module et de bâtiment – étage par étage, avec ses propres outils.' },
          { kind: 'list', items: [
            'En bas à gauche, la puce de l’**Objet** avec un voyant – la toucher ouvre «Plan · …» avec les lignes **Objet** (choisir un autre objet), **Carte** et **Échelle**. L’objet détermine les plans proposés.',
            'Les mêmes outils que sur la carte : **Sélection**, **Symbole**, **Ligne**, **Surface**, **Périmètre de sécurité**, **Note**, **Équipe** et **Mesurer**.',
            '**Étages** en pile : avec les boutons **étage sup./sous-sol** sur le plan, ajouter un étage au-dessus/en dessous.',
            '**Ajuster** et la flèche du nord dans la barre d’affichage, comme sur la carte.',
            '**Équipes** sous forme de marqueurs colorés ; les **Traces** d’une équipe montrent son trajet : **Marquer** à son marqueur pose le point suivant, **Plus** les affiche ou les masque. Les pastilles des équipes sorties sont grisées et barrées.',
            '**Pages photo** – sur le **Tableau**, sous **+ Page**, choisir **Prendre une photo**, **Photo de la photothèque** ou **Photo du journal**, p. ex. pour le plan d’évacuation de la cage d’escalier. Tous les outils du plan et les pastilles d’équipe y fonctionnent. Le rapport imprime la page avec son dessin tant que **Photos** est coché sous **Autres options d’impression**. Sous **+ Page**, **Retirer la page** retire la page photo ouverte, ↶ la ramène avec son dessin.',
            '**Échelle** – sous **Mesurer**, choisir «Échelle» (ou calibrer depuis la ligne **Échelle** derrière la puce de l’objet), les étapes s’affichent en bas d’elles-mêmes : toucher les deux extrémités de l’échelle imprimée, puis saisir la longueur réelle ; **Annuler** l’interrompt. Ensuite lignes, surfaces et **Mesurer** affichent de vrais mètres. Sur un plan sans échelle, **Mesurer** commence par là – le champ reste vide jusqu’à ce qu’une longueur soit saisie, ensuite **Distance** mesure, et ↶ retire une calibration fausse. Sur une page **Photo** du **Tableau**, toucher les deux extrémités d’une distance connue, p. ex. la largeur d’une porte – chaque photo a sa propre échelle.',
            'Une feuille **liée** à la carte mesure déjà d’elle-même – de même que la pile d’étages du bâtiment, qui connaît sa taille d’après l’emprise. La ligne **Échelle** derrière la puce de l’objet dit alors d’où elle vient. On ne calibre à la main que ce qui n’est pas lié.',
            '**Une note rapide à la main ?** Le plan est la surface de croquis : dessiner librement, barrer, griffonner. La carte reste structurée (symboles, lignes, notes) pour que le rapport et le journal restent propres.',
          ] },
          { kind: 'list', only: 'large', items: [
            'Sur les écrans très larges, les **étages** se trouvent côte à côte au lieu d’être en pile si cela les agrandit – le plus haut d’abord.',
          ] },
          { kind: 'sub', text: 'Lier à la carte (géoréférence)' },
          { kind: 'list', items: [
            '**Lier à la carte** (derrière la puce de l’objet) pose cette feuille sur la carte : le plan cède la moitié de la surface, la carte se place à côté. Sur un téléphone il n’y a pas de place pour les deux – la barre du bas passe alors entre **Carte** et le plan, on glisse l’endroit sous le réticule et on touche **+** ; la loupe en bas à gauche montre sur quoi il se trouve, et le statut **0/2** ouvre les étapes. Poser le même endroit sur les deux surfaces – un angle de maison, une hydrante, un croisement. **L’ordre n’a pas d’importance** : une moitié posée trouve seule son homologue, et on peut passer d’une surface à l’autre à volonté. Deux points suffisent à poser la feuille.',
            'Le **feu tricolore** dans la barre dit en permanence où l’on en est : deux points donnent une solution exacte et donc **non vérifiée** – seul le troisième mesure l’écart («4 points · ⌀ 1.2 m»). **Vérifier la superposition** pose la feuille sur la carte pour un contrôle visuel.',
            '**Tirer** une croix posée la déplace, la **toucher** ouvre **Déplacer**, **Retirer le point** ou **Garder**. Toucher **lié** ouvre la **Précision** avec les paires et l’écart ; **Copier** copie les points sur un autre module du même objet, **Retirer** les enlève (avec confirmation seulement sur un plan de la station ; sinon ↶). **Fermer** n’abandonne rien – ce qui est posé est déjà enregistré.',
            'Dès lors, **les deux surfaces montrent les mêmes objets** – pas une copie, le même objet : le toucher montre les données, le tirer le déplace, mêmes sommets et mêmes poignées des deux côtés.',
            'Là où un objet **se trouve** est décidé par la dernière main qui l’a posé : tiré sur une feuille, il est sur la feuille – et suit la correction du lien. Tiré sur la carte, il est au sol. Un lien corrigé replace tout ce qui est posé sur cette feuille – une ligne au journal, qu’un ↶ annule. **Forme de la feuille mesurée** est le même repositionnement sans intervention : l’app a mesuré la feuille ouverte et résolu le lien à sa vraie forme. **Retirer** le lien ne perd rien : la feuille et la carte gardent toutes deux ce qu’elles montrent.',
            'Dans les **Couches**, chaque feuille liée reçoit une ligne propre («Plan (module 2)») : la feuille elle-même, en image sous la carte. Les objets qui y sont posés n’ont plus besoin de ligne – ils appartiennent à la couche sur laquelle ils ont été posés.',
          ] },
          { kind: 'note', text: '**Bâtiment** est UNE case dans la barre des espaces : tant qu’aucun n’est choisi (symbole de contour), elle montre les contours de bâtiment en direct d’OpenStreetMap – toucher un bâtiment, le reprendre, et la case devient la pile d’étages. Si l’intervention a un lieu, le bâtiment y est déjà marqué – vérifier et reprendre suffit. Là où le compte peut choisir un bâtiment, la puce du bâtiment en bas à gauche ramène ensuite au choix par «Plan · …» et sa première ligne, **choisir un autre bâtiment**. Le **module 6** (plans d’étage) est par défaut une simple visionneuse à feuilleter/zoomer – on annote sur la pile d’étages du bâtiment, pas sur le PDF du module 6. Si un module est une visionneuse, la configuration des modules de ce corps le dit.' },
          { kind: 'note', text: '**Dans quel sens se trouve le bâtiment ?** Un toucher sur la **Flèche du nord** de la pile d’étages (dans la barre d’affichage) ouvre la petite fenêtre «Pivoter le bâtiment» : un curseur **Rotation** avec aperçu, plus **Nord en haut** et **Pivoter sur le grand axe** en un seul toucher chacun. Le contour tourne avec, les marquages restent où ils sont sur le bâtiment – et les pages d’étage imprimées montrent l’angle réglé.' },
        ],
      },
      {
        id: 'atemschutz', title: 'Équipes et surveillance PR', icon: 'stopwatch',
        blocks: [
          { kind: 'lead', text: 'Surveillance sans faille de chaque équipe sous PR selon la CSSP – le signal de sécurité est le **temps depuis le dernier contact radio**, et non une autonomie restante estimée.' },
          { kind: 'sub', text: 'Annoncer l’équipe' },
          { kind: 'list', items: [
            'Sous **Équipe**, chaque personne s’ajoute par **Rechercher une personne …**. Toucher un nom dans l’équipe désigne cette personne chef de groupe (**CG**), le **✕** à côté le retire de l’équipe.',
            'La recherche atteint tout l’effectif, pas seulement les présents ; à côté de chaque nom figure ce qui s’y oppose (absent, à la caserne, déjà dans une équipe). Pour un invité (corps voisin), taper le nom et choisir **Ajouter «…» comme invité** – à l’enregistrement, il est aussi ajouté à la présence, où il compte comme la même personne.',
            '**Scan** dans le champ de recherche lit les badges PR avec la caméra : poser les badges côte à côte, puis toucher **Reprendre**. Le bouton manque sur les appareils sans caméra.',
            '**Pression d’entrée** (bar, seulement pour une équipe sous PR ; «Pression» sur le téléphone) et **Canal radio** sont déjà remplis ; toucher la ligne change la valeur.',
            'En dessous, la **Mission** : type (sous ARI Sauver, Éteindre, Fouiller, Sécuriser, Reconnaître, Autre ; sans ARI Circulation, Sanitaire, Alimentation en eau, Sécuriser, Mise à disposition, Autre), **Objectif** en clair et **Conduite** (les conduites déjà dessinées en choix rapide, **N° …** pour une conduite pas encore dessinée). La couleur sur la carte et le plan ne se choisit pas : elle vient de la mission, sinon c’est la prochaine libre.',
            'La mission ne retient personne : **Annoncer l’équipe** fonctionne sans elle. La carte affiche alors **«mission ouverte»**, et un toucher dessus ouvre le formulaire.',
            'Ce qui est saisi survit à une fermeture par **✕** ou par un clic à côté – seul **Annuler** l’efface.',
          ] },
          { kind: 'sub', text: 'Surveillance par équipe' },
          { kind: 'list', items: [
            'L’horloge de chaque équipe compte **depuis le dernier contact** : **Contact ok** → après {contactMin} min jaune **Contact à faire** → après encore {graceSec} s rouge **En retard** avec alarme. Les deux valeurs sont fixées par le corps dans l’administration.',
            '**Contact** confirme le contact radio et réinitialise l’horloge.',
            '**Pression** ouvre les valeurs : **un toucher sur une valeur l’enregistre aussitôt** – il n’y a pas de confirmation. Cela compte comme contact et est journalisé. Mauvaise valeur ? **↶ Annuler** la reprend. À la pression d’alarme, la pression passe au rouge.',
            'Statut **Annoncée → En intervention → Repli → Sortie**. Quand une équipe annoncée entre, toucher **Engager** : le chrono de contact ne démarre qu’alors. **Repli** peut être annulé avec **Poursuivre** ; **Sortie** demande la pression restante. Une équipe sortie revient à la surveillance avec **Réengager** (nouvelle bouteille) – le **relevé de pression du premier engagement est conservé** et figure entièrement sur le rapport.',
            'Les équipes sorties figurent en gris sous **Sorties**. Dans l’ordre «Tel que placées», elles gardent au contraire leur place.',
            'Une **équipe retirée** ne quitte que la surveillance : elle figure toujours sur le rapport, avec tout ce qui a été mesuré, marquée **«Retirée»**. **Équipes retirées** dans l’en-tête la ramène – le message «annuler» est la porte rapide, pas la seule.',
            'Le **journal** par équipe (dépliable) montre chaque contact avec l’heure et la pression.',
            'Le **⋯ Plus** au pied de la carte : **Modifier** ajuste la mission / l’objectif ou l’équipe en cours d’intervention, **Placer** pose l’équipe sur la carte ou sur un plan (ensuite **Montrer sur la carte** ou **Montrer sur le plan** mène à son marqueur), plus conduite, tri et **Retirer**.',
            'Une personne dans une équipe ne peut pas être désinscrite dans la **Présence** – toucher sa ligne saute à la carte de cette équipe et la met brièvement en évidence.',
            'Les équipes en retard remontent en haut et un compteur apparaît. La **cloche** coupe l’alarme par appareil – son **et** notification, et seulement jusqu’à la fin de cette intervention. Si elle est rouge, le navigateur n’a pas autorisé le son : la toucher. La surveillance elle-même n’est jamais muette. Tout est consigné au journal.',
            '**Partager les équipes** (le QR à côté de la cloche, ou en haut sous **Plus** quand la place manque) met les équipes aussi sur un autre appareil – voir «Partager et présenter».',
          ] },
          { kind: 'sub', text: 'Urgence PR' },
          { kind: 'list', items: [
            'Sur une équipe engagée figure la large tuile **Urgence**. On la **maintient appuyée** jusqu’à ce qu’elle soit entièrement remplie – un toucher bref ne déclenche rien.',
            'L’équipe est alors rouge partout, avec sa propre horloge d’urgence et une alarme sur chaque appareil. Sa page dit ce qui compte maintenant : où elle était, dernier contact, dernière pression, canal – et **Engager l’équipe de sécurité**.',
            'On y met fin de la même façon : maintenir **Urgence terminée** appuyé – ou annoncer la **Sortie**, ce qui la termine aussi. Les deux figurent au journal et sur le rapport ; ↶ les reprend.',
          ] },
        ],
      },
      {
        id: 'anwesenheit', title: 'Présence', icon: 'people',
        blocks: [
          { kind: 'lead', text: 'Qui est engagé, et de quand à quand – la base de la feuille de personnel et des heures. L’effectif vient de l’administration ; ici on note seulement qui est là aujourd’hui.' },
          { kind: 'sub', text: 'Saisir' },
          { kind: 'list', items: [
            '**Toucher** une ligne la fait avancer : **non présent → présent → parti → non présent**. Le premier «présent» commence à l’**Heure d’alarme** (on saisit en général après l’arrivée) ; un retour commence maintenant.',
            'Chaque ligne a une **Remarque** («chauffeur TLF», «blessé, relevé 21:40»). Elle dit ce que cette personne a fait ici et figure sur la feuille de personnel. Si une ligne passe par «non présent» par erreur, la remarque revient au prochain «présent».',
            '**Sur place** ou à la **Caserne** forme une paire dans la ligne – la réponse à «qui pourrait-on encore appeler». L’en-tête montre la répartition dès que quelqu’un est à la caserne.',
            'Quelqu’un qui n’est pas sur la liste du personnel (corps voisin, invité) : taper son nom dans la recherche, la dernière ligne devient alors **Ajouter «…» comme invité**. La personne porte la marque **Invité** – une affirmation sur cette intervention, pas sur l’appartenance au corps.',
            'Une personne **dans une équipe** ne peut pas être désinscrite ici – un toucher saute à la carte de l’équipe ; y annoncer d’abord la **Sortie**.',
          ] },
          { kind: 'sub', text: 'Corriger' },
          { kind: 'list', items: [
            '**Annuler / Rétablir** dans la barre d’intervention reprend le dernier toucher. Le journal garde les deux : le toucher et la correction.',
            'Heures fausses ? L’**horloge** de la ligne ouvre les **Plages saisies** de la personne : corriger de/à, aussi pour une plage antérieure si quelqu’un est venu deux fois. Qui revient reçoit une nouvelle plage avec **De retour**.',
            'Les trois vues : **Présence** (qui est là), **Planning** (qui est disponible quand), **Tours** (relèves en bandes).',
          ] },
          { kind: 'note', text: 'La saisie fonctionne aussi **par QR** (affiche à la caserne) : qui s’y inscrit apparaît ici – et les deux côtés peuvent toucher la même personne sans rien perdre.' },
        ],
      },
      {
        id: 'mittel', title: 'Matériel', icon: 'box',
        blocks: [
          { kind: 'lead', text: 'Ce qui a été engagé – depuis le catalogue du corps ou saisi librement. Le rapport en imprime la liste de matériel.' },
          { kind: 'list', items: [
            'Le **Catalogue** vient de l’administration, avec unité et stock («sur le TLF», «Pio»). **+** augmente la quantité, la ligne reste.',
            'La **recherche** montre aussi **où se trouve un engin** : le véhicule, le casier et une photo. La même recherche se trouve dans le menu sous **Engins**, aussi sans intervention. Les deux apparaissent dès que le corps a chargé sa liste d’inventaire.',
            '**Autre matériel** saisit ce que le catalogue ne connaît pas – une désignation et une quantité suffisent.',
            'Si un symbole de matériel (ventilateur, absorbant) est posé sur la carte ou le plan sans être encore saisi, une **barre au-dessus de la liste** le dit : «Posé, mais pas saisi». **Reprendre** saisit tout ce qui manque avec la provenance du stock – un toucher plutôt que la même chose saisie deux fois. S’il y a plus d’une possibilité, le bouton s’appelle **Saisir …** et demande.',
            'Mettre une quantité à **0** ne retire pas la ligne du procès-verbal – le rapport montre ce qui a été engagé et ce qui a été repris.',
          ] },
        ],
      },
      {
        id: 'zeitplan', title: 'Planning et tours', icon: 'clock',
        blocks: [
          { kind: 'lead', text: 'Les deuxième et troisième vues de la présence : non pas «qui est là» mais **qui est disponible quand** – pour une intervention qui dure plus d’un tour.' },
          { kind: 'list', items: [
            'Dans le **Planning**, chaque personne a sa ligne ; tirer planifie une fenêtre de disponibilité, et un toucher sur le nom ouvre les heures à saisir. C’est un **plan**, pas un procès-verbal : il n’écrit aucune présence – celle-ci naît quand quelqu’un touche vraiment.',
            '**Disponible** (rempli pâle) ou **affecté** (contour) – la différence entre «pourrait venir» et «est prévu». Qui était vraiment là figure dessous en **vert plein**, d’après la présence.',
            'La **Période** en haut décide du nombre d’heures visibles à la fois.',
            'Dans **Tours**, les mêmes fenêtres sont groupées en bandes nommées («nuit 22–06») : créer une bande n’écrit aucun tour, et une ligne supprimée ne supprime aucune disponibilité.',
            'Les deux vues s’impriment : **Imprimer** dans l’en-tête – **Disponibilités**, et dès qu’il y a des bandes **Plan des tours** ; en PDF ou directement sur l’imprimante de caserne.',
          ] },
        ],
      },
      {
        id: 'checkliste', title: 'Checklist', icon: 'check',
        blocks: [
          { kind: 'lead', text: 'Une liste avec une recherche : des tâches à dérouler, un référentiel tactique et de mots-clés, les modes d’emploi d’appareils du corps.' },
          { kind: 'list', items: [
            '**Correspondances** vient en premier : les entrées liées à ce que dit le mot-clé de l’intervention.',
            '**Tâches** – listes de contrôle d’intervention (p. ex. conduite, rapport de situation) avec barre de progression ; cocher les points, les embranchements suivent des procédures à plusieurs étapes.',
            'Les groupes de référence du corps – chercher un mot-clé et ouvrir l’entrée (avec code couleur des dangers et croquis) – et les **Modes d’emploi** des appareils.',
          ] },
          { kind: 'lead', text: 'L’état est conservé et synchronisé sur tous les appareils.' },
        ],
      },
      {
        id: 'verlauf', title: 'Journal et entrée', icon: 'verlauf',
        blocks: [
          { kind: 'lead', text: 'Un journal partagé et continu à travers la carte et le plan – la chronique de l’intervention.' },
          { kind: 'list', items: [
            '**Entrée** : un toucher bref ouvre la saisie de texte. **Maintenir appuyé** ouvre deux champs – **Enregistrer** et **Photo** – qui restent jusqu’à ce qu’on en touche un ; le bouton lui-même devient un **✕** et annule. Dans l’entrée même, l’**appareil photo** ouvre la caméra ; le **trombone** à côté propose **Enregistrer** et **Joindre un fichier**.',
            'Dès **une lettre**, des noms sont proposés – effectif, matériel, organisations partenaires, véhicules et groupes d’alarme, plus les postes **CI** et **Rempl. CI**. Un toucher insère le nom entier ; il est mis en évidence dans le journal et sur le rapport imprimé. Écrire le poste donne le nom («CI (Widmer Céline)»), écrire le nom donne le poste. Il n’y a pas de champ «De» séparé : la phrase dit déjà qui a annoncé.',
            'Dès que la phrase se termine par un nom, **→** et **←** sont proposés à côté : un toucher écrit la flèche, et «CI → sanitaire : patient stable» se lit comme le protocole radio qu’est le journal. Sur le papier cela devient «->».',
            'Tant que le champ est **vide**, des puces de départ attendent : d’abord **CI →**, puis les formulations déjà écrites sur cette intervention (sinon la liste du corps). Elles restent jusqu’à ce que l’on tape vraiment – une deuxième puce s’ajoute à la première.',
            'Les actions importantes (symbole posé, dessin créé/supprimé …) sont consignées automatiquement au journal.',
            '**Annuler/Rétablir** s’applique à toute l’intervention – carte, plan, équipes, matériel, checklist, rapport – et à la **Présence**, où il reprend le dernier toucher.',
            'Une entrée de journal avec un lieu ramène à l’endroit dans la carte ou le plan quand on la touche ; photos et notes vocales s’ouvrent/se lisent directement dans le journal.',
            'Une **faute de frappe** se corrige : touche la ligne, puis **Modifier le texte**. C’est possible pour tout ce que quelqu’un a tapé lui-même – pas pour ce que l’app a écrit au sujet d’une action («équipe 2 rentrée»). La ligne porte ensuite **Corrigé HH:MM** ; le texte d’origine reste dans le journal et dans la chaîne de vérification.',
            '**Lecture** (▶ au journal) rejoue la carte et le plan à un instant antérieur (curseur temporel ; l’édition est bloquée pendant ce temps). Pendant l’intervention elle s’ouvre à «Maintenant», et **Lire** repart du début ; après la clôture elle s’ouvre au début. Sur un téléphone, ▶ se trouve à la règle temporelle.',
            'Le texte à moitié saisi dans l’**Entrée** reste, même si l’app se recharge – photos et notes vocales non.',
          ] },
          { kind: 'sub', text: 'En suspens' },
          { kind: 'list', items: [
            'Le bouton **Point** à côté de «Info · Ordre · Mesure immédiate» fait d’une entrée un point en suspens : il reste ouvert jusqu’à ce qu’il soit coché. Son menu : **Sans rappel**, **Urgent** ou **Pas de point en suspens** – et sous **Message sur** les points déjà ouverts, auxquels cette entrée est rattachée comme **Message**.',
            'Les points ouverts figurent **en haut du journal**, les urgents tout en haut, puis les plus anciens. L’heure dit **quand ils ont été donnés** ; un toucher dessus montre plutôt leur âge. L’anneau à gauche les coche.',
            'Un point en suspens rassemble des **Messages** : un toucher sur la ligne ouvre les détails, où **Saisir un message** en écrit un – avec tout ce qu’une entrée sait faire, donc aussi en note vocale ou en photo. Tous les messages figurent sous leur point, et dans le journal chacun porte le début du point comme renvoi ; un toucher dessus y saute.',
            'Un point en suspens n’a de lui-même **aucune échéance** – sur le lieu du sinistre, personne ne rappelle à l’heure. Qui en veut une la choisit dans le même menu sous **Point en suspens – rappel dans** : **10 min**, **30 min**, **60 min** ou **Heure …** avec jour et heure – dans le même sélecteur d’heure que partout (rouleaux, ou saisir l’heure), aujourd’hui ou l’un des prochains jours ; un moment déjà passé ne peut pas être repris. Un rappel fait aussi de l’entrée un point en suspens ; sur un **Message**, il fixe ou déplace plutôt le rappel de son point. Un rappel n’est donc plus une sorte de ligne à part, mais une entrée qui se signale en plus d’elle-même – avec type, photo et note vocale comme toute autre. Dans la liste, l’échéance figure comme heure à côté de la ligne.',
            'Sur le rapport, ils apparaissent comme **«Ordres / points en suspens»** avec Quoi, Qui, Donné et Fait ; ceux encore ouverts figurent comme **ouvert**. La section peut être décochée sous **Autres options d’impression** (le **▾** à côté du PDF). Sur le **tableau**, la même liste est une page «Ordres / points en suspens» – coché d’un côté, coché de l’autre.',
            'Une organisation partenaire dont le rapport indique l’heure sous **Appelée** figure aussi parmi les points en suspens jusqu’à son arrivée. **Sur place** inscrit l’heure dans le rapport ; toucher le nom permet de saisir une arrivée annoncée, de corriger l’heure ou de noter **Décommandée**.',
          ] },
          { kind: 'note', text: 'La personne ou le service responsable est reconnu dans la description et inscrit sous **Qui** : le premier nom ou lien du texte que l’application reconnaît et met en évidence. Avec «Werkhof Oberwil fournit du matériel de barrage», par exemple, Werkhof Oberwil est repris – à condition qu’il soit saisi comme organisation partenaire.' },
        ],
      },
      {
        id: 'rapport', title: 'Rapport et clôture', icon: 'doc',
        blocks: [
          { kind: 'lead', text: 'Le **Rapport d’intervention** est une surface à part dans la barre des espaces, après Matériel – une feuille de saisie préremplie, pas un formulaire à partir de zéro. Il se complète tout au long de l’intervention, pas seulement à la fin.' },
          { kind: 'list', only: 'wide', items: [
            'Sur les écrans larges, le rapport est en deux colonnes, sur les grands écrans en trois ou quatre : à gauche le **formulaire** à remplir (alarme, bref rapport, heures, remarques, retour à la centrale d’engagement), à côté la **mise en concordance** à cocher (présences, matériel, organisations partenaires, photos).',
          ] },
          { kind: 'list', only: 'phone', items: [
            'En bas, on passe de **Rapport** à **Personnel & Matériel** et à **Annexes**.',
          ] },
          { kind: 'list', items: [
            'Sous le titre figure ce qui est saisi – et une puce **Contrôle** qui compte ce qui est **en suspens** («4 en suspens · 1 remarque»). Un toucher ouvre la liste de ce qui reste ouvert parmi : rapport succinct, chef d’intervention, personne de contact, fin d’intervention, retour à la CET, présences, matériel, divergences. Rien de tout cela ne bloque jamais l’impression.',
            'Le **Cadrage du croquis** se trouve à côté du formulaire : déplacer, zoomer, **Portrait/Paysage** et le **Croquis à** – quel moment l’image montre, avec des repères là où quelque chose s’est produit. Ce qui s’imprime est exactement ce qui est à l’écran ; il n’y a pas d’étape de confirmation.',
            '**Rapport d’intervention (PDF)** (**Créer le PDF** dès que tout est saisi) produit le rapport fini – rendu côté serveur, un seul bouton. Le **▾** à côté, **Autres options d’impression**, choisit les sections – ce qui part sur le papier (croquis, plans, bâtiment, PR, présences, matériel, journal d’intervention, ordres / points en suspens, photos …) – et télécharge les annexes en ZIP. Le menu reste ouvert pendant que l’on coche.',
            'Là où un corps exploite une **imprimante de caserne** : **Imprimer** met le rapport dans sa file d’attente. Mis en file n’est pas imprimé – tant qu’un travail reste en suspens, **Impression en attente** figure sous l’en-tête du rapport, avec **Vérifier** et **Annuler**. Le rapport ne compte comme établi que lorsque l’imprimante annonce «imprimé».',
            'Si le corps a déposé ses propres formulaires (Administration › Rapport), **Formulaires & liens** apparaît à la fin, sous le cadrage du croquis – une liste à cocher. **Ouvrir** appelle le formulaire avec le mot-clé, le lieu, la date et le chef d’intervention déjà remplis, dans la mesure où le lien le prévoit. La coche se met à la main : l’app ne voit pas si un formulaire a été envoyé.',
            'Si quelque chose cloche dans l’enregistrement – une chaîne de vérification rompue, une note vocale sans transcription, une photo encore en file d’attente –, le **Contrôle** le compte comme **remarque** ; si tout est en ordre, la puce n’apparaît pas.',
            'La personne de contact, le responsable et le retour à la centrale portent un **Sans objet** en fin de ligne – pour la fausse alarme ou la nappe d’huile où ils n’existent pas. C’est une réponse, pas un contournement : elle est consignée et figure ainsi au rapport.',
            '**Clore l’intervention** clôt l’intervention et fixe l’heure de fin – dans l’en-tête du rapport dès que toutes les indications obligatoires sont remplies et que le rapport est établi en PDF ou imprimé ; sinon **Clore** dans le menu, et le dialogue cite ce qui manque encore. Ensuite, le rapport ne peut plus qu’être lu et signé. Les photos et notes vocales non encore synchronisées le sont d’abord ; si c’est impossible (hors ligne), elles **restent enregistrées sur cet appareil** et seront synchronisées à la prochaine ouverture – la confirmation dit combien.',
            '**Remise du lieu d’intervention** (facultatif) : à qui, téléphone, heure, ainsi que **État et dangers restants**. Une fois le destinataire saisi, il peut signer du doigt. Sa copie est le **Procès-verbal de remise (PDF)** dans le ▾ à côté du PDF.',
            '**Télécharger la carte (GeoJSON)** dans le même ▾ enregistre les symboles et les dessins des couches visibles en fichier pour la protection civile, la police ou le canton. Les noms sur la carte figurent dans le fichier, les photos non.',
            '**Signatures** (facultatives) : le chef d’intervention et le commandant signent du doigt – en intervention comme après la clôture. Si la partie signée change ensuite, la signature figure comme **non valable** ; un toucher signe à nouveau.',
            '**Transmettre** (dans le menu) ou **Partager** (en bas du rapport – sur un téléphone sous **Annexes**), puis **Créer le lien** : un lien vers cette intervention uniquement, en lecture seule – plus sous «Partager et présenter».',
          ] },
          { kind: 'note', text: 'Une intervention close peut être **rouverte** – les compléments ultérieurs apparaissent dans le journal et dans le rapport comme **compléments**, et rien n’est perdu.' },
        ],
      },
      {
        id: 'links', title: 'Partager et présenter', icon: 'link',
        blocks: [
          { kind: 'lead', text: '**Transmettre** dans le menu d’une intervention ouverte, ou la section **Partager** du rapport (sur un téléphone sous **Annexes**), ouvre le partage : là où le choix apparaît, choisir **Intervention · lire** ; **Créer le lien** donne le QR code et l’adresse. **Révoquer le lien** le rend invalide après confirmation.' },
          { kind: 'list', items: [
            '**Intervention · lire** – carte, plans, journal, photos, heures. Sans connexion, rien ne peut être modifié. Pour la centrale, le CI et un corps voisin pendant l’intervention, pour la commune et le corps voisin après : il est valable 90 jours, aussi après la clôture. Ensuite, **Créer le lien** en fait un nouveau d’un seul toucher. Le lecteur ne voit que les personnes saisies à l’intervention.',
            '**Équipes · utiliser** – seulement les équipes de cette intervention, à tenir sur un appareil à part (aux équipes : **Partager les équipes**). Ce qui y est saisi figure au rapport. Valable jusqu’à la clôture.',
            'Qui ouvre le QR code de **Partager les équipes** voit d’abord une page qui dit en trois phrases ce qu’il faut faire. Après **Je reprends**, le PC voit l’heure sous **Partager les équipes**.',
            'Collaborer plutôt que regarder ? **Se connecter** sur l’autre appareil – un lien ne fait de personne un éditeur. Le menu d’un appareil à lien propose pour cela **Se connecter**.',
          ] },
          { kind: 'sub', text: 'Présenter' },
          { kind: 'list', items: [
            '**Présenter** – dans le menu, sur la carte de l’intervention ouverte, à côté de **Transmettre** – démarre aussitôt : qui a l’intervention ou le lien de lecture ouvert peut **Suivre** – son écran montre ce que montre le tien, sur chaque surface.',
            '**Montrer** fait d’un toucher un point et d’un trait une ligne, qui s’estompent – visibles par tous, rien n’est enregistré.',
            '**Terminer** arrête ; **Ne plus suivre** libère son propre écran. Si une présentation est déjà en cours, on peut la **Reprendre**. Présenter nécessite du réseau.',
          ] },
        ],
      },
      {
        id: 'erfassung', title: 'Saisie par QR code', icon: 'cam',
        blocks: [
          { kind: 'lead', text: 'Là où un corps a activé la saisie (Administration › «Connexions»), un **poster QR** à la caserne ouvre la vue de saisie – sans connexion, pour tous ceux qui n’ont pas accès à une tablette. Une intervention sans rapport terminé y reste un nombre de jours défini (14 par défaut) ; ensuite, compléter sur la tablette du PC.' },
          { kind: 'list', items: [
            'Choisir l’intervention. **Présences**, **Matériel**, **Rapport** et **Clôture** se trouvent en bas sur le téléphone ou à gauche sur la tablette.',
            'Choisir **Caserne** ou **Sur place** à côté du nom. La première arrivée prend par défaut l’heure de l’alarme. Toucher l’heure pour la corriger.',
            'Toucher le nom pour changer de lieu ou choisir **Parti**. **De retour** ouvre une nouvelle période. La flèche près du nombre annule la dernière modification.',
            '**Rapport** regroupe aussi le résumé, les heures d’alarme et de départ, les partenaires et les photos. Sous **Clôture**, chaque élément manquant mène au champ à compléter. On peut imprimer avec des champs vides.',
            'Les données rejoignent la **même intervention** que la tablette du poste de commandement et sont fusionnées (avec un avis de contrôle en cas d’écart).',
            'En repli, il existe la **feuille de saisie vierge (PDF)** à imprimer et à compléter à la main : dans le **Rapport**, dans le ▾ à côté du PDF.',
          ] },
        ],
      },
      {
        id: 'sync', title: 'Multi-appareils et hors ligne', icon: 'check',
        blocks: [
          { kind: 'lead', text: 'Tous les appareils voient la même intervention en direct.' },
          { kind: 'list', items: [
            'Les modifications sont synchronisées automatiquement ; l’indicateur en haut montre l’état.',
            'Si deux appareils changent des données différentes du même objet, par exemple le nom et la position, les deux restent. S’ils changent la même donnée, celle transmise en dernier est retenue, et le journal le dit. Position, rotation et forme comptent ensemble comme une seule donnée.',
            '**Consultation** : les observateurs voient la carte en direct, sans les outils tactiques.',
          ] },
          { kind: 'sub', text: 'Hors ligne' },
          { kind: 'list', items: [
            '**Préparation hors ligne** : l’app installée va chercher d’elle-même carte, plans, symboles et couches de référence peu après l’ouverture d’une intervention – sans dialogue, sans notification. **Toutes** les couches cartographiques configurées sont chargées, y compris celle qui est masquée : l’expérience montre qu’on l’active une fois le réseau déjà perdu. Tant qu’une intervention est ouverte, **Tout charger pour le hors ligne** sous **Réglages › Cet appareil** fait de même à la main. Dans les apps pour téléphone et tablette, le bouton s’appelle **Synchroniser**, dans **Cet appareil** ; il fonctionne aussi sans intervention.',
            'La quantité chargée dépend du **Rayon hors ligne** de la station (dans l’administration, le même pour tous les appareils).',
            'Ce qui est réellement prêt est indiqué par **Réglages › Cet appareil** dans le menu – ligne par ligne : carte, plans, symboles, matières dangereuses, couches de référence, effectif, stockage de l’appareil. La **météo** nécessite le réseau. Les adresses et les objets enregistrés restent consultables hors ligne.',
            'Seule l’**app installée** est fiable hors ligne. Dans un onglet de navigateur, le stockage peut être vidé à tout moment, et l’onglet devrait encore être ouvert à la prochaine intervention.',
            'Sans réseau, tout ce qui est sur l’appareil continue de fonctionner : dessiner et poser des symboles, équipes, présence, matériel, journal et rapport. Photos, documents et notes vocales restent sur l’appareil et partent plus tard. Le PDF du rapport et **Imprimer** nécessitent le réseau.',
            'Un **Éditeur** peut ouvrir une intervention ou un exercice même sans réseau. Les autres appareils ne la voient qu’au retour du réseau. Laisser l’intervention ouverte jusque-là – seule celle qui est ouverte envoie ses entrées.',
            'Si le lieu, l’heure et le type (réel ou exercice) d’une intervention ouverte sans réseau correspondent à une intervention en cours, l’app demande avant l’envoi **Est-ce la même intervention ?** **Vérifier l’attribution** ouvre l’autre intervention (s’il y en a plusieurs : **Ouvrir** sur la bonne) ; là, **Clarifier**, puis **Joindre l’original** y ajoute tes entrées pour consultation. **Synchroniser comme intervention distincte** garde les deux. Jusqu’à la réponse, tout reste sur l’appareil.',
            'Dès que le réseau revient, les modifications partent d’elles-mêmes et sont fusionnées avec les autres appareils. Tant que quelque chose est en attente, l’indicateur en haut le dit.',
          ] },
        ],
      },
      {
        id: 'bedienung', title: 'Utilisation et jour/nuit', icon: 'move',
        blocks: [
          { kind: 'sub', text: 'Toucher et glisser (tactile/iPad)' },
          { kind: 'list', items: [
            'Un doigt déplace la carte/le plan ; deux doigts zooment (pincer).',
            'Quand l’app revient de l’arrière-plan, plus aucun outil n’est en main – un dessin commencé demande comme toujours s’il reste.',
            'Un seul doigt zoome aussi : **toucher deux fois** zoome ; **toucher, puis appuyer de nouveau et tirer** zoome en continu – vers le bas pour agrandir, vers le haut pour réduire. Pareil sur la carte et le plan, avec la **Sélection**. Un outil a la priorité : là où il touche (points, mesure, ajouter, note, cercle …), chaque toucher lui appartient ; là où il trace (main levée, multiple), toucher deux fois zoome toujours. Deux doigts zooment toujours. Une ligne ou une surface posée point par point se termine avec ✓, jamais en touchant deux fois.',
            'Toucher **Sélection** une nouvelle fois fait passer le bouton sur **Multiple** : un cadre tiré sélectionne plusieurs objets. Toucher d’abord un objet, puis le tirer – un doigt sur un objet non sélectionné déplace la carte. Lignes, surfaces et cercles se déplacent avec **✥**. Un seul objet sélectionné se copie avec **Dupliquer** dans la barre de la sélection.',
            '**Maintenir appuyé** un point de mesure, de ligne ou de surface jusqu’à ce que l’anneau soit fermé le supprime ; le **+** au milieu d’un segment en ajoute un.',
          ] },
          { kind: 'sub', text: 'Souris', only: 'keyboard' },
          { kind: 'list', only: 'keyboard', items: [
            'La molette zoome ; un **clic droit** sur un point de mesure, de ligne ou de surface le supprime.',
          ] },
          { kind: 'list', only: 'large', items: [
            '**Grand écran :** si tout est trop petit sur un écran 4K, le zoom du navigateur agrandit toute l’application – 150 % convient en général ([[Ctrl]] [[+]], sur Mac [[⌘]] [[+]]).',
          ] },
          { kind: 'sub', text: 'Touches', only: 'keyboard' },
          { kind: 'list', only: 'keyboard', items: [
            '[[Esc]] revient d’un niveau – outil, panneau ouvert, sélection (l’ordre complet sous **Raccourcis clavier**).',
            '[[Suppr]] / [[Retour arrière]] supprime la sélection (pas pendant la saisie dans un champ).',
          ] },
          { kind: 'sub', text: 'Barres avec libellés' },
          { kind: 'list', items: [
            'Dans les **Réglages** ([[⌘]] [[,]]) sous «Étiquettes des barres» : **Activé** écrit sous chaque symbole son mot – dans la barre de gauche et de droite, dans la barre de l’outil choisi (pour la ligne «Main levée» · «Points» · «Annuler») et dans la barre d’affichage en bas à droite, en intervention comme sur «Carte & objets». **Désactivé** ne laisse partout que les symboles – aussi sur les boutons de la barre du haut («Annuler», «Rétablir», «Journal», «Entrée») et sur les boutons flottants au bord de la carte («Info bâtiment», «Mesures gaz»). «Journal», «Info bâtiment» et «Mesures gaz» ouvrent ce qu’ils sont d’un appui ; maintenir «Entrée» propose mémo vocal et photo. Pour tous ceux qui ne connaissent pas encore les symboles par cœur – les barres deviennent un peu plus larges, et en intervention «Déplier» n’est alors plus nécessaire. Sur le **téléphone**, c’est **Activé** dès le départ.',
            'Si c’est désactivé, seul le symbole reste ; un toucher sur **Déplier** montre les noms tant que la barre reste ouverte.',
            'Partout ailleurs : **maintenir appuyé** un bouton qui ne porte qu’un symbole – après un court instant, son mot apparaît en bulle au-dessus, avec une brève vibration sur tactile. Relâcher ne déclenche **pas** le bouton : demander ce qu’est une chose ne doit pas la faire en même temps. À la souris, il suffit de survoler.',
          ] },
          { kind: 'sub', text: 'Jour / nuit' },
          { kind: 'list', items: [
            'Dans les **Réglages** ([[⌘]] [[,]]) sous «Schéma de couleurs» : Automatique (suit la lumière du jour), Appareil (suit le clair/sombre de la tablette ou du téléphone), Jour ou Nuit. Le mode nuit atténue la carte et l’interface pour l’obscurité.',
          ] },
        ],
      },
      {
        id: 'verwaltung', title: 'Administration et données de la station', icon: 'gear',
        blocks: [
          { kind: 'lead', text: 'Tout ce qui vaut pour l’ensemble du corps – personnel, grades, véhicules, matériel, couches cartographiques, plans d’objet, checklists – se gère sous **Administration**, pas pendant une intervention. L’accès est une **Clé d’administration** propre, ce n’est pas le NIP d’intervention. L’administration s’ouvre dans un navigateur : l’adresse de la station, suivie de **/admin**.' },
          { kind: 'sub', text: 'Le classeur (Excel)' },
          { kind: 'list', items: [
            'Sous **Objets & modèles › Classeur**, les listes du corps forment un seul fichier Excel : le télécharger, le modifier dans Excel, Numbers ou LibreOffice, le réimporter. Huit feuilles – Personal, Dienstgrade, Fahrzeuge, Mittel, Mittel-Bestände, Quellen, Partnerorganisationen, Symbolfelder (les feuilles portent ces noms dans le fichier).',
            'Un **Aperçu** précède toujours l’écriture : feuille par feuille, ce qui serait nouveau, ce qui change, ce qui disparaît – et chaque ligne refusée avec sa feuille et son numéro. Tant qu’une ligne est refusée, rien n’est importé, pas même les lignes correctes. Rien n’est écrit avant la confirmation, et annuler n’écrit rien.',
            'Réimporter le même fichier ne change absolument rien. Le téléchargement est donc aussi le modèle – et on peut le prendre sans risque juste pour regarder.',
          ] },
          { kind: 'note', text: '**Une feuille absente n’est pas une feuille vide.** Supprimer une feuille entière du fichier laisse cette liste inchangée. N’en supprimer que les lignes en gardant la ligne de titre la vide – c’est exactement ainsi qu’on vide une liste volontairement.' },
          { kind: 'note', text: '**«Absent» veut dire deux choses.** Une personne absente de la feuille «Personal» est **désactivée**, jamais supprimée – les interventions clôturées résolvent son nom par cette ligne. Un identifiant absent d’une des autres listes est **retiré**. L’aperçu emploie exactement ces deux mots et ne se contente pas de compter.' },
          { kind: 'sub', text: 'Si malgré tout ça tourne mal' },
          { kind: 'list', items: [
            'Chaque modification des **Listes** conserve l’état précédent : **Sauvegarde › Dernières modifications** les montre avec l’heure et en restaure un – que l’auteur soit un formulaire, le classeur ou le terminal.',
            '**Le personnel n’y figure pas.** Les personnes ne sont pas de la configuration, mais des enregistrements propres – un import qui ne touche que la feuille Personal n’apparaît pas du tout sous «Dernières modifications». En contrepartie personne n’y est jamais supprimé, seulement désactivé : annuler revient à réactiver. Pour restaurer la liste entière, reprenez le fichier téléchargé avant l’import.',
            'Le classeur n’est **pas une sauvegarde** : il ne couvre que les listes. La sauvegarde est l’export JSON sous **Sauvegarde**.',
          ] },
        ],
      },
    ],

    search: 'Rechercher dans l’aide …',
    searchHint: 'Essaie un autre mot-clé – la recherche porte sur les titres et le texte.',
    clip: 'Vidéo (en allemand) :',
  },
}
