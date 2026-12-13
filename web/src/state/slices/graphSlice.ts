import { createSelector, createSlice, nanoid, type PayloadAction } from "@reduxjs/toolkit";
import type { Edge, ID, Node } from "../types/domain";
import type { GraphState } from "../types/ui";

const initialState: GraphState = {
    id: null,
    name: null,

    nodesById: {},
    nodeIds: [],

    edgesById: {},
    edgeIds: [],

    selectedNodeId: null,
    selectedEdgeId: null,
};

export const graphSlice = createSlice({
    name: "graph",
    initialState,
    reducers: {

        createGraph(state, action: PayloadAction<{ id?: ID; name: string }>) {
            state.id = action.payload.id ?? nanoid();
            state.name = action.payload.name;
            state.nodesById = {};
            state.nodeIds = [];
            state.edgesById = {};
            state.edgeIds = [];
            state.selectedNodeId = null;
            state.selectedEdgeId = null;
        },

        addNode: {
            reducer(state, action: PayloadAction<Node>) {
                const n = action.payload;
                if (state.nodesById[n.id]) return;
                state.nodesById[n.id] = n;
                state.nodeIds.push(n.id);
                state.selectedNodeId = n.id;
            },
            prepare(label: string, x?: number, y?: number) {
                return { payload: { id: nanoid(), label, x, y } satisfies Node };
            }
        },

        updateNode(state, action: PayloadAction<{ id: ID; changes: Partial<Node> }>) {
            const { id, changes } = action.payload;
            if (!state.nodesById[id]) return;
            state.nodesById[id] = { ...state.nodesById[id], ...changes };
        },

        removeNode(state, action: PayloadAction<ID>) {
            const id = action.payload;
            if (!state.nodesById[id]) return;
            delete state.nodesById[id];
            state.nodeIds = state.nodeIds.filter(x => x !== id);

            // edges löschen die Node benutzen
            for (const eid of [...state.edgeIds]) {
                const e = state.edgesById[eid];
                if (e.from === id || e.to === id) {
                    delete state.edgesById[eid];
                    state.edgeIds = state.edgeIds.filter(x => x !== eid);
                }
            }

            if (state.selectedNodeId === id) state.selectedNodeId = null;
        },

        addEdge: {
            reducer(state, action: PayloadAction<Edge>) {
                const e = action.payload;
                if (state.edgesById[e.id]) return;
                // Prevent duplicate from:to pairs
                const isDuplicate = state.edgeIds.some(
                    id => state.edgesById[id].from === e.from && state.edgesById[id].to === e.to
                );
                if (isDuplicate) return;
                state.edgesById[e.id] = e;
                state.edgeIds.push(e.id);
                state.selectedEdgeId = e.id;
            },
            prepare(from: ID, to: ID, label?: string) {
                return { payload: { id: nanoid(), from, to, label } satisfies Edge };
            }
        },

        removeEdge(state, action: PayloadAction<ID>) {
            const id = action.payload;
            if (!state.edgesById[id]) return;
            delete state.edgesById[id];
            state.edgeIds = state.edgeIds.filter(x => x !== id);
            if (state.selectedEdgeId === id) state.selectedEdgeId = null;
        },

        /** Mehrere Relationen in EINEM Schritt löschen (ein Undo-Schritt). */
        removeManyEdges(state, action: PayloadAction<ID[]>) {
            const drop = new Set(action.payload.filter(id => state.edgesById[id]));
            if (drop.size === 0) return;
            for (const id of drop) delete state.edgesById[id];
            state.edgeIds = state.edgeIds.filter(x => !drop.has(x));
            if (state.selectedEdgeId && drop.has(state.selectedEdgeId)) state.selectedEdgeId = null;
        },

        selectNode(state, action: PayloadAction<ID | null>) {
            const id = action.payload;
            state.selectedNodeId = id && state.nodesById[id] ? id : null;
        },

        selectEdge(state, action: PayloadAction<ID | null>) {
            const id = action.payload;
            state.selectedEdgeId = id && state.edgesById[id] ? id : null;
        },

        upsertManyEdges(state, action: PayloadAction<Edge[]>) {
            for (const e of action.payload) {
                if (!state.edgesById[e.id]) {
                    state.edgesById[e.id] = e;
                    state.edgeIds.push(e.id);
                }
            }
        },

        replaceAllEdges(state, action: PayloadAction<Edge[]>) {
            state.edgesById = {};
            state.edgeIds = [];
            state.selectedEdgeId = null;
            for (const e of action.payload) {
                state.edgesById[e.id] = e;
                state.edgeIds.push(e.id);
            }
        },

        setGraphName(state, action: PayloadAction<string | null>) {
            state.name = action.payload;
        },

        removeDuplicateEdges(state) {
            const seen = new Set<string>();
            const toRemove: ID[] = [];
            for (const id of state.edgeIds) {
                const e = state.edgesById[id];
                const key = `${e.from}:${e.to}`;
                if (seen.has(key)) {
                    toRemove.push(id);
                } else {
                    seen.add(key);
                }
            }
            for (const id of toRemove) {
                delete state.edgesById[id];
            }
            state.edgeIds = state.edgeIds.filter(id => !toRemove.includes(id));
            if (state.selectedEdgeId && !state.edgesById[state.selectedEdgeId]) {
                state.selectedEdgeId = null;
            }
        },

    }
});

export const {
    createGraph,
    addNode, updateNode, removeNode,
    addEdge, removeEdge, removeManyEdges,
    selectNode, selectEdge,
    setGraphName,
    upsertManyEdges,
    replaceAllEdges,
    removeDuplicateEdges,
} = graphSlice.actions;

export default graphSlice.reducer;

export const selectNodes = createSelector(
    (s: { graph: GraphState }) => s.graph.nodesById,
    (s: { graph: GraphState }) => s.graph.nodeIds,
    (nodesById, nodeIds) => nodeIds.map(id => nodesById[id])
);

export const selectEdges = createSelector(
    (s: { graph: GraphState }) => s.graph.edgesById,
    (s: { graph: GraphState }) => s.graph.edgeIds,
    (edgesById, edgeIds) => edgeIds.map(id => edgesById[id])
);
