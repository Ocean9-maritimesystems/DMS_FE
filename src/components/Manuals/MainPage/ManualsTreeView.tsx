import React, { useImperativeHandle, forwardRef, useState, useRef, useEffect } from 'react';
import { Tree, type TreeProps, type TreeEventNodeEvent } from "primereact/tree";
import { TreeNode } from 'primereact/treenode';
import { Dialog } from 'primereact/dialog';
import { ContextMenu } from 'primereact/contextmenu';
import { useDispatch, useSelector } from 'react-redux';
import { RootState } from '../../../store/store';
import { setError, setSelectedManualNodeObj } from '../../../store/slices/appSlice';
import { Button } from 'primereact/button';
import { InputText } from 'primereact/inputtext';
import type { ContextMenu as ContextMenuType } from 'primereact/contextmenu';
import { ConfirmDialog, confirmDialog } from 'primereact/confirmdialog';
import 'primereact/resources/themes/lara-light-blue/theme.css';
import 'primereact/resources/primereact.min.css';
import 'primeicons/primeicons.css';
import dmsLifecycleService, { errorMessage } from '../../../services/DMSLifecycleService';
import AddEditManual, { type ManualFormData } from '../AddEditManual/AddEditManual';
import VesselDetails, { type VesselFormData } from '../../VesselDetails/VesselDetails';
import ManualDetails from '../ViewManuals/ManualDetails';
import ManualAckList from '../ViewManuals/ManualAckList';
import notify from '../../../services/notify';

export interface ManualsTreeViewProps {
    userId: string;
    /** Dashboard/menu filter (?mode=). Matches are selectable; their parents are shown disabled. */
    calledMode?: string;
    /** Manual to select and show when the tree has loaded (?id= in the address). */
    focusManualId?: string;
}

interface TreeNodeData extends TreeNode {
    data: {
        dM_ManualID: number;
        dM_ManualVersionID: number;
        parentID: number;
        manualLevel: number;
    };
}

/** What the Manuals page can ask of the tree (ref). */
export interface ManualsTreeViewHandle {
    refreshTree: () => void;
}

type TreeSelectionEvent = Parameters<NonNullable<TreeProps['onSelectionChange']>>[0];
type TreeNodeClickEvent = Parameters<NonNullable<TreeProps['onNodeClick']>>[0];

/**
 * A node's key exactly as the API sent it (a number for manuals). The tree compares the selected key with
 * node.key using ===, so it must be kept as it is: turned into text, no node matched and a click on a manual did
 * not open it.
 */
type NodeKey = string | number;

/** The key in a tree event (single selection: the key itself), or null. */
const rawKey = (value: unknown): NodeKey | null => (typeof value === 'string' || typeof value === 'number' ? value : null);

/** A node's key as text, for comparing and for expandedKeys (whose keys are text). */
const keyOf = (node: TreeNode | null | undefined): string | null => (node?.key == null ? null : String(node.key));

/** Find a node by key (number or text) without changing the selected manual. */
const findNode = (list: TreeNode[], key: NodeKey | null): TreeNode | null => {
    if (key == null) return null;
    for (const node of list) {
        if (keyOf(node) === String(key)) return node;
        const child = node.children ? findNode(node.children, key) : null;
        if (child) return child;
    }
    return null;
};

/** Keys of every node that has children (for expanding a filtered tree). */
const allBranchKeys = (list: TreeNode[], keys: { [key: string]: boolean } = {}) => {
    for (const node of list) {
        if (node.children && node.children.length) {
            keys[String(node.key)] = true;
            allBranchKeys(node.children, keys);
        }
    }
    return keys;
};

/** First node the user may select (parents shown only for context have selectable = false). */
const firstSelectable = (list: TreeNode[]): TreeNode | null => {
    for (const node of list) {
        if (node.selectable !== false) return node;
        const child = node.children ? firstSelectable(node.children) : null;
        if (child) return child;
    }
    return null;
};

/** The nodes whose label (or a child's) contains the search text, with their parents. */
const filterTree = (list: TreeNode[], searchTerm: string): TreeNodeData[] => {
    const filtered: TreeNodeData[] = [];
    const term = searchTerm.toLowerCase();
    for (const node of list) {
        const labelMatch = String(node.label ?? '').toLowerCase().includes(term);
        const childrenMatch = node.children ? filterTree(node.children, searchTerm) : [];
        if (labelMatch || childrenMatch.length > 0) {
            filtered.push({ ...(node as TreeNodeData), children: childrenMatch.length > 0 ? childrenMatch : undefined });
        }
    }
    return filtered;
};

const ManualsTreeView = forwardRef<ManualsTreeViewHandle, ManualsTreeViewProps>(({ userId, calledMode, focusManualId }, ref) => {
    const dispatch = useDispatch();
    const appInfo = useSelector((state: RootState) => state.appInfo);
    const [nodes, setNodes] = useState<TreeNodeData[]>([]);
    const [allNodes, setAllNodes] = useState<TreeNodeData[]>([]);
    const [loading, setLoading] = useState(true);
    const [selectedNodeKey, setSelectedNodeKey] = useState<NodeKey | null>(null);
    const [selectedNodeLabel, setSelectedNodeLabel] = useState<string | null | undefined>(null);
    const [searchValue, setSearchValue] = useState('');
    const [contextMenuSelectionKey, setContextMenuSelectionKey] = useState<NodeKey | null>(null);
    const [expandedKeys, setExpandedKeys] = useState<{ [key: string]: boolean }>({});
    const [visibleAddEditDialog, setVisibleAddEditDialog] = useState<boolean>(false);
    const [visibleVesselDetailsDialog, setVisibleVesselDetailsDialog] = useState<boolean>(false);
    const [visibleManualDetailsDialog, setVisibleManualDetailsDialog] = useState<boolean>(false);
    const [visibleVslAckDialog, setVisibleVslAckDialog] = useState<boolean>(false);
    const [selectedAction, setSelectedAction] = useState<string>('Add');
    const [headerText, setHeaderText] = useState<string>('Add Manual');
    const cm = useRef<ContextMenuType | null>(null);

    useImperativeHandle(ref, () => ({
        refreshTree
    }));

    const contextMenuItems = [
        {
            label: 'Add Manual',
            icon: 'pi pi-plus',
            items: [
                {
                    label: 'As Sub Manual',
                    icon: 'pi',
                    command: () => {
                        setVisibleAddEditDialog(true);
                        setHeaderText('Add Sub Manual : ' + selectedNodeLabel);
                        setSelectedAction('AddSubLevel');
                    }
                },
                {
                    label: 'At Same Level',
                    icon: 'pi',
                    command: () => {
                        setVisibleAddEditDialog(true);
                        setHeaderText('Add Manual');
                        setSelectedAction('AddSameLevel');
                    }
                }
            ]
        },
        {
            label: 'Edit Manual',
            icon: 'pi pi-pencil',
            command: () => { 
                setVisibleAddEditDialog(true); 
                setHeaderText('Edit Manual : ' + selectedNodeLabel); 
                setSelectedAction('Edit'); },
            disabled: !(appInfo.selectedManualNodeObj &&
                        (String(appInfo.selectedManualNodeObj.data.statusString).toUpperCase() === 'DRAFT' ||
                         String(appInfo.selectedManualNodeObj.data.statusString).toUpperCase() === 'RELEASED'))
        },
        {
            label: 'Delete ',
            icon: 'pi pi-trash',
            items: [
                {
                    label: 'Manual',
                    icon: 'pi',
                    command: () => {
                        if (selectedNodeKey != null) confirmManualDelete(String(selectedNodeKey));
                    }
                },
                {
                    label: 'Latest Version',
                    icon: 'pi',
                    command: () => {
                        if (selectedNodeKey != null) confirmLatestVersionDelete(String(selectedNodeKey));
                    }
                }
            ]
        },
        { separator: true },
        {
            label: 'Assign Manual Rights (To Ack)',
            icon: 'pi pi-user-plus',
            command: () => { 
                setVisibleVesselDetailsDialog(true); 
                setHeaderText('Assign Manual Rights'); 
                setSelectedAction('Edit'); }
        },
        { separator: true },
        {
            label: 'View Manual Details',
            icon: 'pi pi-eye',
            command: () => { 
                setVisibleManualDetailsDialog(true); 
                setHeaderText('View Manual Details : ' + selectedNodeLabel); 
            }
        },
        {
            label: 'View Manual Rights (To Ack)',
            icon: 'pi pi-check',
            command: () => { 
                setVisibleVesselDetailsDialog(true); 
                setHeaderText('View Manual Rights'); 
                setSelectedAction('View'); }
        },
        {
            label: 'View User Acks',
            icon: 'pi pi-check',
            command: () => { 
                setVisibleVslAckDialog(true); 
                setHeaderText('Acknowledgement tracking: ' + selectedNodeLabel); 
                setSelectedAction('View'); }
        }
    ];

    useEffect(() => {
        const fetchData = async () => {
            await LoadTreeNodeData();
        };

        fetchData();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [calledMode, focusManualId]);

    /** Reloads the tree (after a change on the right: favourite, approve, edit) and keeps the same manual selected. */
    const refreshTree = () => {
        LoadTreeNodeData(selectedNodeKey ?? appInfo.selectedManualNodeObj?.key ?? null);
    };

    /**
     * Loads the tree. keepKey: the manual to have selected afterwards (the one shown, or one just added or edited),
     * chosen from the data just loaded - not by an effect, which ran before the reload had arrived and then let it
     * fall back to the first manual. Without keepKey (or when it is no longer in the tree): the ?id= manual, else
     * the first one.
     */
    const LoadTreeNodeData = async (keepKey: NodeKey | null = null) => {
        try {
            const modeQuery = calledMode ? `&calledMode=${encodeURIComponent(calledMode)}` : '';
            const data: TreeNodeData[] = (await dmsLifecycleService.getApiCall(`Manuals/GetTreeViewManualList?userId=${userId}${modeQuery}`)) || [];
            setAllNodes(data);
            setNodes(data);
            setSearchValue('');

            if (calledMode) {
                // Filtered: open every branch so all matches are visible; keep the manual shown when it still
                // matches, else select the first match.
                setExpandedKeys(allBranchKeys(data));
                const kept = findNode(data, keepKey);
                if (kept && kept.selectable !== false) {
                    setSelectedNodeKey(kept.key ?? null);
                    setSelectedNodeLabel(kept.label);
                    dispatch(setSelectedManualNodeObj(kept));
                    return;
                }
                const first = firstSelectable(data);
                setSelectedNodeKey(first?.key ?? null);
                setSelectedNodeLabel(first ? first.label : null);
                dispatch(setSelectedManualNodeObj(first));
                return;
            }
            
            if (keepKey != null && focusOn(data, String(keepKey), true)) {
                return;
            }
            else if (focusManualId && focusOn(data, String(focusManualId))) {
                return;
            }
            else {
                const firstNode = getFirstNodeKey(data);
                if (firstNode && firstNode.key) {
                    const firstKey = String(firstNode.key);
                    setExpandedKeys({ [firstKey]: true });
                    setSelectedNodeLabel(firstNode.label);
                    dispatch(setSelectedManualNodeObj(firstNode));
                    setSelectedNodeKey(data[0].key ?? null);
                }
            }
        } catch (err: unknown) {
            dispatch(setError(errorMessage(err, 'The manuals could not be loaded.')));
        } finally {
            setLoading(false);
        }
    }

    /**
     * Selects the manual with this key and opens the branches above it. False when it is not in the tree.
     * keepOpen: the branches already open stay open (a reload); otherwise only the path to it is open.
     */
    function focusOn(list: TreeNode[], key: string, keepOpen = false): boolean {
        const path: string[] = [];
        const find = (nodesList: TreeNode[]): TreeNode | null => {
            for (const node of nodesList) {
                if (String(node.key) === key) return node;
                if (node.children && node.children.length) {
                    path.push(String(node.key));
                    const hit = find(node.children);
                    if (hit) return hit;
                    path.pop();
                }
            }
            return null;
        };
        const node = find(list);
        if (!node) return false;
        const keys: { [k: string]: boolean } = {};
        path.forEach((k) => { keys[k] = true; });
        setExpandedKeys(prev => (keepOpen ? { ...prev, ...keys } : keys));
        setSelectedNodeKey(node.key ?? null);
        setSelectedNodeLabel(node.label);
        dispatch(setSelectedManualNodeObj(node));
        return true;
    }

    function getFirstNodeKey(list: TreeNodeData[]): TreeNodeData | null {
        return list && list.length > 0 ? list[0] : null;
    }
    
    const onContextMenu = (event: TreeEventNodeEvent) => {
        if (event.node.selectable === false) return; // context-only parent: no actions
        setContextMenuSelectionKey(event.node.key ?? null);
        setSelectedNodeKey(event.node.key ?? null);
        setSelectedNodeLabel(event.node.label);
        dispatch(setSelectedManualNodeObj(event.node));
        cm.current?.show(event.originalEvent);
    };

    const onSelectionChange = (e: TreeSelectionEvent) => {
        const key = rawKey(e.value); // a number for manuals: kept as it is
        const target = findNode(nodes, key);
        if (target && target.selectable === false) return; // parents shown only for context cannot be opened
        setSelectedNodeKey(key);
        setSelectedNodeLabel(target ? target.label : null);
        if (target) dispatch(setSelectedManualNodeObj(target));
    };

    const onSearchChange = (e: React.ChangeEvent<HTMLInputElement>) => applySearch(e.target.value);

    const applySearch = (value: string) => {
        setSearchValue(value);

        if (value.trim() === '') {
            setNodes(allNodes);
            setExpandedKeys({});
        } else {
            const filtered = filterTree(allNodes, value);
            setNodes(filtered);
            expandAll();
            // The manual on the right must be one of the results: when the search hides it, open the first match
            // (or show nothing when nothing matches).
            const stillShown = selectedNodeKey != null && findNode(filtered, selectedNodeKey);
            if (!stillShown) {
                const firstMatch = firstSelectable(filtered);
                setSelectedNodeKey(firstMatch?.key ?? null);
                setSelectedNodeLabel(firstMatch ? firstMatch.label : null);
                dispatch(setSelectedManualNodeObj(firstMatch));
            }
        }
    };

    /** The first manual that can be opened (parents shown only for context are skipped). */
    const firstSelectable = (list: TreeNode[]): TreeNodeData | null => {
        for (const n of list) {
            if (n.selectable !== false) return n as TreeNodeData;
            const hit = n.children ? firstSelectable(n.children) : null;
            if (hit) return hit;
        }
        return null;
    };

    const onNodeSelect = (event: TreeNodeClickEvent) => {
        if (event.node.selectable === false) return;
        setSelectedNodeKey(event.node.key ?? null);
        setSelectedNodeLabel(event.node.label);
    };

    const expandAll = () => {
        const keys: { [key: string]: boolean } = {};

        const traverse = (list: TreeNode[]) => {
            for (const node of list) {
                if (node.children) {
                    keys[String(node.key)] = true;
                    traverse(node.children);
                }
            }
        };

        traverse(nodes);
        setExpandedKeys(keys);
    };

    const collapseAll = () => {
        setExpandedKeys({});
    };
    
    const updateManuals = async (data: ManualFormData) => {
        try {
            let url = '';
            if (selectedAction === 'AddSubLevel' || selectedAction === 'AddSameLevel') {
                url = 'Manuals/AddManual';
            } else if (selectedAction === 'Edit') {
                url = 'Manuals/EditManual';
            }

            const response = await dmsLifecycleService.postApiCall<{ manualId?: number | string } | null>(url, data);

            setVisibleAddEditDialog(false);
            if (selectedAction === 'AddSubLevel' || selectedAction === 'AddSameLevel') {
                // The new manual, selected (its parent opened) so its rights can be set next.
                await LoadTreeNodeData(response?.manualId ?? null);
                setVisibleVesselDetailsDialog(true);
            } else {
                await LoadTreeNodeData(data.DM_ManualID);
            }
                      
        } catch (err: unknown) {
            dispatch(setError(errorMessage(err, 'The manual could not be saved.')));
        }
    }

    const updateVesselDetails = async (data: VesselFormData) => {
        try {
            const url = 'Manuals/UpdateManualRights';           
            await dmsLifecycleService.postApiCall(url, data);

            setVisibleVesselDetailsDialog(false);
            await LoadTreeNodeData(selectedNodeKey);
        } catch (err: unknown) {
            dispatch(setError(errorMessage(err, 'The manual rights could not be saved.')));
        }
    }

    const confirmManualDelete = (nodeKey: string) => {
        confirmDialog({
            message: 'Are you sure you want to delete the selected manual?',
            header: 'Confirm Delete',
            icon: 'pi pi-exclamation-triangle',
            accept: () => callManualDeleteAPI(nodeKey),
            reject: () => { }
        });
    };

    const callManualDeleteAPI = async (nodeKey: string) => {
        try {
            setSelectedAction('');
            await dmsLifecycleService.deleteApiCall(`Manuals/DeleteManual/${nodeKey}`);
            await LoadTreeNodeData();
        } catch (err: unknown) {
            notify.error(errorMessage(err), 'Delete failed');
        }
    };

    const confirmLatestVersionDelete = (nodeKey: string) => {
        confirmDialog({
            message: 'Are you sure you want to delete the latest version of selected manual?',
            header: 'Confirm Delete',
            icon: 'pi pi-exclamation-triangle',
            accept: () => callLatestVersionDeleteAPI(nodeKey),
            reject: () => { }
        });
    };

    const callLatestVersionDeleteAPI = async (nodeKey: string) => {
        try {
            setSelectedAction('');
            // Only the latest version (the manual itself stays): api/Manuals/DeleteManualVersion.
            await dmsLifecycleService.deleteApiCall(`Manuals/DeleteManualVersion/${nodeKey}`);
            await LoadTreeNodeData(nodeKey); // the manual stays: keep it selected
        } catch (err: unknown) {
            notify.error(errorMessage(err), 'Delete failed');
        }
    };

    /** "1.10 - Name" shown as a light number column with the name beside it (long names wrap under the name). */
    const treeLabel = (node: TreeNode) => {
        const text = String(node.label ?? '');
        const cut = text.indexOf(' - ');
        if (cut <= 0) return <span className="tree-label__name">{text}</span>;
        return (
            <span className="tree-label" title={text}>
                <span className="tree-label__no">{text.slice(0, cut)}</span>
                <span className="tree-label__name">{text.slice(cut + 3)}</span>
            </span>
        );
    };

    if (loading) return <div className="tree-loading">Loading manuals…</div>

    return (
        <div className="tree-maincontainer">
            <div className="p-inputgroup">
                <span className="tree-search">
                    <i className="pi pi-search" aria-hidden="true" />
                    <InputText
                        placeholder="Search manuals…"
                        aria-label="Search manuals"
                        value={searchValue}
                        onChange={onSearchChange}
                        onKeyDown={(e) => { if (e.key === 'Escape' && searchValue) applySearch(''); }}
                    />
                    {searchValue && (
                        <button type="button" className="tree-search__clear" aria-label="Clear search" title="Clear search"
                            onClick={() => applySearch('')}>
                            <i className="pi pi-times" aria-hidden="true" />
                        </button>
                    )}
                </span>
                <div className="tree-tools">
                    <Button icon="pi pi-angle-double-down" className="tree-tool-btn" text tooltip="Expand all" tooltipOptions={{ position: 'bottom' }}
                        aria-label="Expand all" onClick={expandAll} />
                    <Button icon="pi pi-angle-double-up" className="tree-tool-btn" text tooltip="Collapse all" tooltipOptions={{ position: 'bottom' }}
                        aria-label="Collapse all" onClick={collapseAll} />
                </div>
            </div>
            <div className="tree-view-container" style={{ padding: 0, margin: 0 }}>
                <ConfirmDialog className="manual-delete-confirm" />
                <ContextMenu 
                    model={contextMenuItems}
                    ref={cm} 
                    className="compact-contextmenu"
                    appendTo="self"
                    style={{ minWidth: '300px' }}
                    pt={{
                        root: { 
                            className: 'no-left-padding',
                            style: { paddingLeft: 0 }
                        },
                        menu: {
                            style: { paddingLeft: 0 }
                        },
                        menuitem: {
                            style: { paddingLeft: 0 }
                        },
                        action: {
                            style: { paddingLeft: '0.25rem' }
                        }
                        }} />
                <Tree
                    value={nodes}
                    selectionMode="single"
                    onNodeClick={onNodeSelect}
                    // The key as the API sent it (the tree's type says text; it compares with === against node.key).
                    selectionKeys={selectedNodeKey as string | null}
                    onSelectionChange={onSelectionChange}
                    expandedKeys={expandedKeys}
                    onToggle={(e) => setExpandedKeys(e.value)}
                    contextMenuSelectionKey={(contextMenuSelectionKey ?? undefined) as string | undefined}
                    onContextMenu={onContextMenu}
                    emptyMessage={calledMode ? 'No manuals match this filter.' : 'No manuals found.'}
                    className="custom-tree"
                    nodeTemplate={treeLabel}
                    style={{ 
                    border: 'none', 
                    padding: 0, 
                    paddingTop: '2px',
                    margin: 0,
                    background: 'var(--bg-secondary)'
                }}
                />
            </div>
            <Dialog 
                header={headerText}
                className="manual-edit-dialog"
                visible={visibleAddEditDialog}
                style={{ width: 'min(1200px, 96vw)', height: '92vh' }}
                contentStyle={{ padding: '0.1rem', backgroundColor: '#e5eefbff' }}
                headerStyle={{ backgroundColor: '#d2e3f9ff', borderBottom: '3px solid blue'  , height: '50px'}}
                onHide={() => { if (!visibleAddEditDialog) return; setVisibleAddEditDialog(false); }}>
                <AddEditManual
                    onSubmit={updateManuals}
                    closeForm={() => { setVisibleAddEditDialog(false); }}
                    selectedAction={selectedAction}
                    selectedManualID={selectedNodeKey != null ? Number(selectedNodeKey) : -1}
                    selectedManualVersionID={selectedNodeKey ? Number(appInfo.selectedManualNodeObj?.data?.dM_ManualVersionID) : -1}
                />
            </Dialog>

            <Dialog header={headerText}
                className="manual-rights-dialog"
                visible={visibleVesselDetailsDialog}
                style={{ width: '1320px', maxWidth: '96vw', maxHeight: '92vh' }}
                contentStyle={{ height: '100%', padding: '0.5rem', backgroundColor: '#e5eefbff' }}
                onHide={() => { if (!visibleVesselDetailsDialog) return; setVisibleVesselDetailsDialog(false); }}>
                <VesselDetails
                    manualTitle={selectedNodeLabel? selectedNodeLabel : ''}
                    onSubmit={updateVesselDetails}
                    closeForm={() => setVisibleVesselDetailsDialog(false)}
                    selectedAction={selectedAction}
                    selectedManualID={selectedNodeKey ? Number(selectedNodeKey) : -1}
                />
            </Dialog>

            <Dialog header={headerText}
                className="manual-dialog"
                visible={visibleManualDetailsDialog}
                style={{ width: '1100px', maxWidth: '96vw', maxHeight: '92vh' }}
                contentStyle={{ padding: '0.5rem', backgroundColor: '#e5eefbff' }}
                headerStyle={{ backgroundColor: '#d2e3f9ff', borderBottom: '3px solid blue' }}
                onHide={() => { if (!visibleManualDetailsDialog) return; setVisibleManualDetailsDialog(false); }}>
                <ManualDetails
                    closeForm={() => setVisibleManualDetailsDialog(false)}
                    dmManualVersionID={selectedNodeKey ? Number(appInfo.selectedManualNodeObj?.data?.dM_ManualVersionID) : -1}
                />
            </Dialog>

            <Dialog header={headerText}
                visible={visibleVslAckDialog}
                style={{ width: '70%', maxHeight: '90vh', minWidth: '90vh', margin: '0px' }}
                contentStyle={{ height: '100%', padding: '0.2em', backgroundColor: '#e5eefbff' }}
                headerStyle={{ backgroundColor: '#d2e3f9ff', borderBottom: '3px solid blue' }}
                onHide={() => { if (!visibleVslAckDialog) return; setVisibleVslAckDialog(false); }}>
                <ManualAckList
                    closeForm={() => setVisibleVslAckDialog(false)}
                    dm_ManualID={selectedNodeKey ? Number(appInfo.selectedManualNodeObj?.data?.dm_ManualID) : -1}
                />
            </Dialog>
        </div>
    );
});

export default ManualsTreeView;