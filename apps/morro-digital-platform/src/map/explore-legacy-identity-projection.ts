// Derived exact-key index; the migration JSON remains authoritative.
// The contract test verifies every key and both approved identifiers.
export const legacyPlaceIdentityProjection: Readonly<
  Record<string, readonly [string, string]>
> = Object.freeze({
  "hotels:amendoeira-hotel:-13.3778281:-38.9172358": [
    "place-amendoeira-hotel",
    "business-amendoeira-hotel",
  ],
  "hotels:bahia-bacana-pousada:-13.3780883:-38.9146208": [
    "place-bahia-bacana-pousada",
    "business-bahia-bacana-pousada",
  ],
  "hotels:bangalo-dos-sonhos:-13.3813335:-38.9230751": [
    "place-bangalo-dos-sonhos",
    "business-bangalo-dos-sonhos",
  ],
  "hotels:cantinho-da-josete:-13.3805442:-38.9176643": [
    "place-cantinho-da-josete",
    "business-cantinho-da-josete",
  ],
  "hotels:casa-celestino-residence:-13.3785577:-38.9154647": [
    "place-casa-celestino-residence",
    "business-casa-celestino-residence",
  ],
  "hotels:casa-rossa:-13.3839687:-38.9192849": [
    "place-casa-rossa",
    "business-casa-rossa",
  ],
  "hotels:hotel-anima:-13.4362563:-38.9015526": [
    "place-hotel-anima",
    "business-hotel-anima",
  ],
  "hotels:hotel-karapitangui:-13.4331980:-38.9028129": [
    "place-hotel-karapitangui",
    "business-hotel-karapitangui",
  ],
  "hotels:hotel-morro-da-saudade:-13.3815967:-38.9115716": [
    "place-hotel-morro-da-saudade",
    "business-hotel-morro-da-saudade",
  ],
  "hotels:hotel-morro-de-sao-paulo:-13.3791591:-38.9166547": [
    "place-hotel-morro-de-sao-paulo",
    "business-hotel-morro-de-sao-paulo",
  ],
  "hotels:ilha-da-saudade:-13.3783634:-38.9141991": [
    "place-ilha-da-saudade",
    "business-ilha-da-saudade",
  ],
  "hotels:passarte:-13.3784605:-38.9167964": [
    "place-passarte",
    "business-passarte",
  ],
  "hotels:perola-do-morro:-13.3781645:-38.9149192": [
    "place-perola-do-morro",
    "business-perola-do-morro",
  ],
  "hotels:portalo:-13.3775523:-38.9175756": [
    "place-portalo",
    "business-portalo",
  ],
  "hotels:porto-dos-milagres:-13.3785587:-38.9139954": [
    "place-porto-dos-milagres",
    "business-porto-dos-milagres",
  ],
  "hotels:pousada-colibri:-13.3810625:-38.9194670": [
    "place-pousada-colibri",
    "business-pousada-colibri",
  ],
  "hotels:pousada-da-praca:-13.3784618:-38.9167360": [
    "place-pousada-da-praca",
    "business-pousada-da-praca",
  ],
  "hotels:pousada-dos-passaros:-13.3795141:-38.9172535": [
    "place-pousada-dos-passaros",
    "business-pousada-dos-passaros",
  ],
  "hotels:pousada-fazenda-caeiras:-13.3883252:-38.9061135": [
    "place-pousada-fazenda-caeiras",
    "business-pousada-fazenda-caeiras",
  ],
  "hotels:pousada-natureza:-13.3775104:-38.9171534": [
    "place-pousada-natureza",
    "business-pousada-natureza",
  ],
  "hotels:pousada-porto-de-cima:-13.3798535:-38.9191331": [
    "place-pousada-porto-de-cima",
    "business-pousada-porto-de-cima",
  ],
  "hotels:pousada-timbalada:-13.3812838:-38.9108804": [
    "place-pousada-timbalada",
    "business-pousada-timbalada",
  ],
  "hotels:safira-do-morro:-13.3785061:-38.9156415": [
    "place-safira-do-morro",
    "business-safira-do-morro",
  ],
  "hotels:uma-janela-para-o-sol:-13.3795410:-38.9170652": [
    "place-uma-janela-para-o-sol",
    "business-uma-janela-para-o-sol",
  ],
  "hotels:vila-dos-orixas-boutique-hotel-e-spa:-13.4369703:-38.9014342": [
    "place-vila-dos-orixas-boutique-hotel-e-spa",
    "business-vila-dos-orixas-boutique-hotel-e-spa",
  ],
  "hotels:vila-guaiamu:-13.3844636:-38.9095831": [
    "place-vila-guaiamu",
    "business-vila-guaiamu",
  ],
  "hotels:vila-morro-do-sao-paulo:-13.3771876:-38.9172992": [
    "place-vila-morro-do-sao-paulo",
    "business-vila-morro-do-sao-paulo",
  ],
  "hotels:villa-dos-corais-pousada:-13.3866345:-38.9059675": [
    "place-villa-dos-corais-pousada",
    "business-villa-dos-corais-pousada",
  ],
  "hotels:village-paraiso-tropical:-13.3829153:-38.9092912": [
    "place-village-paraiso-tropical",
    "business-village-paraiso-tropical",
  ],
  "hotels:xerife-hotel:-13.3777890:-38.9172378": [
    "place-xerife-hotel",
    "business-xerife-hotel",
  ],
  "nightlife:mama-iate:-13.3804000:-38.9115000": [
    "place-mama-iate",
    "business-mama-iate",
  ],
  "nightlife:toca-do-morcego:-13.3766787:-38.9172057": [
    "place-toca-do-morcego",
    "toca-do-morcego",
  ],
  "restaurants:andina-cozinha-latina:-13.3792418:-38.9183595": [
    "place-andina-cozinha-latina",
    "business-andina-cozinha-latina",
  ],
  "restaurants:bar-e-restaurante-da-morena:-13.3783060:-38.9153863": [
    "place-bar-e-restaurante-da-morena",
    "business-bar-e-restaurante-da-morena",
  ],
  "restaurants:barraca-da-miriam:-13.3994793:-38.9077185": [
    "place-barraca-da-miriam",
    "business-barraca-da-miriam",
  ],
  "restaurants:basilico:-13.3784237:-38.9168768": [
    "place-basilico",
    "business-basilico",
  ],
  "restaurants:bizu:-13.3786053:-38.9140910": ["place-bizu", "business-bizu"],
  "restaurants:branco-e-negro:-13.3780582:-38.9165422": [
    "place-branco-e-negro",
    "business-branco-e-negro",
  ],
  "restaurants:cafe-das-artes:-13.3780708:-38.9168545": [
    "place-cafe-das-artes",
    "business-cafe-das-artes",
  ],
  "restaurants:canoa:-13.3834070:-38.9089515": [
    "place-canoa",
    "business-canoa",
  ],
  "restaurants:chez-max:-13.3821402:-38.9098947": [
    "place-chez-max",
    "business-chez-max",
  ],
  "restaurants:dizi-10:-13.3798625:-38.9176810": [
    "place-dizi-10",
    "business-dizi-10",
  ],
  "restaurants:forno-a-lenha-de-mercedes:-13.3782428:-38.9167199": [
    "place-forno-a-lenha-de-mercedes",
    "business-forno-a-lenha-de-mercedes",
  ],
  "restaurants:ki-massa:-13.3776254:-38.9149403": [
    "place-ki-massa",
    "business-ki-massa",
  ],
  "restaurants:la-tabla:-13.3778440:-38.9153651": [
    "place-la-tabla",
    "business-la-tabla",
  ],
  "restaurants:minha-louca-paixao:-13.3811575:-38.9104565": [
    "place-minha-louca-paixao",
    "business-minha-louca-paixao",
  ],
  "restaurants:morena-bela:-13.3787233:-38.9171560": [
    "place-morena-bela",
    "business-morena-bela",
  ],
  "restaurants:o-casarao-restaurante:-13.3783360:-38.9170869": [
    "place-o-casarao-restaurante",
    "business-o-casarao-restaurante",
  ],
  "restaurants:papoula:-13.3800138:-38.9176327": [
    "place-papoula",
    "business-papoula",
  ],
  "restaurants:papoula-culinaria-artesanal:-13.3806731:-38.9176579": [
    "place-papoula-culinaria-artesanal",
    "business-papoula-culinaria-artesanal",
  ],
  "restaurants:patricia:-13.3796798:-38.9185071": [
    "place-patricia",
    "business-patricia",
  ],
  "restaurants:pedra-sobre-pedra:-13.3791779:-38.9126813": [
    "place-pedra-sobre-pedra",
    "business-pedra-sobre-pedra",
  ],
  "restaurants:ponto-9-99:-13.3776986:-38.9152394": [
    "place-ponto-9-99",
    "business-ponto-9-99",
  ],
  "restaurants:ponto-g:-13.3779031:-38.9159823": [
    "place-ponto-g",
    "business-ponto-g",
  ],
  "restaurants:recanto-do-aviador:-13.3855501:-38.9074130": [
    "place-recanto-do-aviador",
    "business-recanto-do-aviador",
  ],
  "restaurants:restaurante-alecrim:-13.3779464:-38.9160303": [
    "place-restaurante-alecrim",
    "business-restaurante-alecrim",
  ],
  "restaurants:restaurante-do-francisco:-13.3903382:-38.9346791": [
    "place-restaurante-do-francisco",
    "business-restaurante-do-francisco",
  ],
  "restaurants:sabor-da-terra:-13.3779873:-38.9162855": [
    "place-sabor-da-terra",
    "business-sabor-da-terra",
  ],
  "restaurants:sambass:-13.3803168:-38.9120116": [
    "place-sambass",
    "business-sambass",
  ],
  "restaurants:santa-luzia:-13.3827694:-38.9094546": [
    "place-santa-luzia",
    "business-santa-luzia",
  ],
  "restaurants:santa-villa:-13.3803643:-38.9123260": [
    "place-santa-villa",
    "business-santa-villa",
  ],
  "restaurants:six-club:-13.3807296:-38.9111405": [
    "place-six-club",
    "business-six-club",
  ],
  "restaurants:tempeiro-caseiro:-13.3785007:-38.9165185": [
    "place-tempeiro-caseiro",
    "business-tempeiro-caseiro",
  ],
  "shops:absolute:-13.3785049:-38.9142015": [
    "place-absolute",
    "business-absolute",
  ],
  "shops:coruja:-13.3781062:-38.9166445": ["place-coruja", "business-coruja"],
  "shops:havaianas:-13.3782977:-38.9166961": [
    "place-havaianas",
    "business-havaianas",
  ],
  "shops:imoveis-brasil-bahia:-13.3789313:-38.9137477": [
    "place-imoveis-brasil-bahia",
    "business-imoveis-brasil-bahia",
  ],
  "shops:local-brasil:-13.3784357:-38.9141403": [
    "place-local-brasil",
    "business-local-brasil",
  ],
  "shops:mateus-esquadrais:-13.4046577:-38.9159330": [
    "place-mateus-esquadrais",
    "business-mateus-esquadrais",
  ],
  "shops:sao-pedro-imobiliaria:-13.3825579:-38.9106646": [
    "place-sao-pedro-imobiliaria",
    "business-sao-pedro-imobiliaria",
  ],
  "shops:super-zimbo:-13.4044608:-38.9160512": [
    "place-super-zimbo",
    "business-super-zimbo",
  ],
  "shops:zimbo-dive:-13.3831358:-38.9091292": [
    "place-zimbo-dive",
    "business-zimbo-dive",
  ],
} as const);
