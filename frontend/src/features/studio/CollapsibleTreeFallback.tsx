import React, { useState } from 'react';
import { ChevronDown, ChevronRight, FolderTree } from 'lucide-react';
import type { MindmapTreeNode } from '../../types';

interface CollapsibleTreeFallbackProps {
  tree: MindmapTreeNode;
}

const TreeNodeItem: React.FC<{ node: MindmapTreeNode; depth: number }> = ({ node, depth }) => {
  const [open, setOpen] = useState(true);
  const hasChildren = node.children && node.children.length > 0;

  return (
    <div className={depth > 0 ? 'ml-4 border-l border-indigo-200 pl-3' : ''}>
      <div className="my-1 flex items-center gap-1.5">
        {hasChildren ? (
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className="rounded p-0.5 text-indigo-600 hover:bg-indigo-50"
          >
            {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          </button>
        ) : (
          <span className="ml-1 inline-block h-1.5 w-1.5 rounded-full bg-indigo-400" />
        )}
        <span
          className={`rounded-lg px-2.5 py-1 text-xs ${
            depth === 0
              ? 'bg-indigo-600 font-bold text-white'
              : depth === 1
                ? 'bg-indigo-50 font-semibold text-indigo-900'
                : 'bg-slate-100 text-slate-700'
          }`}
        >
          {node.label}
        </span>
      </div>

      {hasChildren && open && (
        <div>
          {node.children.map((child) => (
            <TreeNodeItem key={child.id} node={child} depth={depth + 1} />
          ))}
        </div>
      )}
    </div>
  );
};

export const CollapsibleTreeFallback: React.FC<CollapsibleTreeFallbackProps> = ({ tree }) => {
  return (
    <div className="rounded-2xl border border-indigo-100 bg-white p-4">
      <div className="mb-3 flex items-center gap-2 text-xs font-bold text-indigo-700">
        <FolderTree className="h-4 w-4" />
        <span>Chế độ Cây kiến thức phân cấp</span>
      </div>
      <TreeNodeItem node={tree} depth={0} />
    </div>
  );
};
