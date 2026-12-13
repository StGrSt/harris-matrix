// Namensräume je Bereich (2026-10-14). Neue Namensräume hier UND in
// NAMESPACES eintragen.
import de_common from './locales/de/common';
import de_app from './locales/de/app';
import de_graph from './locales/de/graph';
import de_graphParts from './locales/de/graphParts';
import de_layout from './locales/de/layout';
import de_import from './locales/de/import';
import de_importPipeline from './locales/de/importPipeline';
import de_validation from './locales/de/validation';
import de_state from './locales/de/state';
import de_relations from './locales/de/relations';
import de_analysis from './locales/de/analysis';
import de_structure from './locales/de/structure';
import de_export from './locales/de/export';
import de_geo from './locales/de/geo';
import de_properties from './locales/de/properties';
import de_cloud from './locales/de/cloud';
import de_chains from './locales/de/chains';
import en_common from './locales/en/common';
import en_app from './locales/en/app';
import en_graph from './locales/en/graph';
import en_graphParts from './locales/en/graphParts';
import en_layout from './locales/en/layout';
import en_import from './locales/en/import';
import en_importPipeline from './locales/en/importPipeline';
import en_validation from './locales/en/validation';
import en_state from './locales/en/state';
import en_relations from './locales/en/relations';
import en_analysis from './locales/en/analysis';
import en_structure from './locales/en/structure';
import en_export from './locales/en/export';
import en_geo from './locales/en/geo';
import en_properties from './locales/en/properties';
import en_cloud from './locales/en/cloud';
import en_chains from './locales/en/chains';

const de = {
    common: de_common,
    app: de_app,
    graph: de_graph,
    graphParts: de_graphParts,
    layout: de_layout,
    import: de_import,
    importPipeline: de_importPipeline,
    validation: de_validation,
    state: de_state,
    relations: de_relations,
    analysis: de_analysis,
    structure: de_structure,
    export: de_export,
    geo: de_geo,
    properties: de_properties,
    cloud: de_cloud,
    chains: de_chains,
};
const en = {
    common: en_common,
    app: en_app,
    graph: en_graph,
    graphParts: en_graphParts,
    layout: en_layout,
    import: en_import,
    importPipeline: en_importPipeline,
    validation: en_validation,
    state: en_state,
    relations: en_relations,
    analysis: en_analysis,
    structure: en_structure,
    export: en_export,
    geo: en_geo,
    properties: en_properties,
    cloud: en_cloud,
    chains: en_chains,
};

export const resources = { de, en };

export const NAMESPACES = Object.keys(de) as (keyof typeof de)[];
