#!/usr/bin/env python3
"""Project a private registry backup into a text-free, deterministic fixture."""
import argparse
import datetime
import getpass
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile

PROTECTED = [Path.home() / name for name in ('.zeron', '.claude', '.codex')]
STATUSES = {'pending', 'active', 'completed'}
KINDS = {'ask', 'approve', 'choose', 'review', 'handoff', 'notice'}


def permitted(path):
    path = Path(path).expanduser().resolve()
    if any(path == root.resolve() or root.resolve() in path.parents for root in PROTECTED):
        raise ValueError('protected path refused')
    return path


def title(value):
    return 'x' * len(value or '')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('backup', help='SQLite .backup copy in the system temporary directory')
    parser.add_argument('output', help='fixture JSON output')
    args = parser.parse_args()
    backup, output = permitted(args.backup), permitted(args.output)
    temp_root = Path(tempfile.gettempdir()).resolve()
    if not any(root in backup.parents for root in (temp_root, Path('/private/tmp').resolve())) or not backup.is_file():
        raise ValueError('backup must be a file in the system temporary directory')
    if backup == output:
        raise ValueError('output must differ from backup')
    with tempfile.TemporaryDirectory(prefix='mast-fixture-') as directory:
        registry = Path(directory) / 'registry.json'
        # The query writes the sensitive snapshot only inside this private directory.
        query = "select writefile('" + str(registry).replace("'", "''") + "',bytes) from snapshots where doc_id='registry1'"
        result = subprocess.run(['sqlite3', '-readonly', str(backup), query], capture_output=True)
        if result.returncode or not registry.is_file():
            raise ValueError('cannot read registry snapshot from backup')
        source = json.loads(registry.read_bytes())
    if source.get('v') != 1 or source.get('pending'):
        raise ValueError('unsupported registry version or pending registry operations')
    rows = [r for r in source['rows'] if not r.get('deleted')]
    def records(kind):
        return sorted((r for r in rows if r['kind'] == kind), key=lambda r: r['id'])
    spaces, items, requests = (records(k) for k in ('spaces', 'workItems', 'userActionRequests'))
    ids = {}
    for prefix, collection in [('project', spaces), ('ticket', items), ('ask', requests)]:
        ids.update({row['id']: f'{prefix}-{i:05}' for i, row in enumerate(collection, 1)})
    all_times = [r['fields'][key] for r in items + requests for key in ('createdAt', 'updatedAt') if isinstance(r['fields'].get(key), int)]
    origin = min(all_times) if all_times else 0
    def offset(fields, key):
        value = fields.get(key)
        return value - origin if isinstance(value, int) else None
    projects = [{'id': ids[r['id']], 'name': title(r['fields'].get('path')), 'workflowId': 'workflow-' + ids[r['id']]} for r in spaces]
    tickets, shape = [], []
    dependencies = []
    item_lookup = {r['id']: r for r in items}
    depth_counts = {}
    def timestamp(value):
        return (datetime.datetime(2000, 1, 1, tzinfo=datetime.timezone.utc) + datetime.timedelta(milliseconds=value or 0)).isoformat().replace('+00:00', 'Z')
    for r in items:
        f = r['fields']; status = f.get('status')
        if status not in STATUSES or f.get('spaceId') not in ids:
            raise ValueError('unsupported ticket status or missing project')
        tickets.append({'id': ids[r['id']], 'projectId': ids[f['spaceId']], 'title': title(f.get('title')), 'nodeId': None, 'group': status, 'status': {'pending': 'queued', 'active': 'running', 'completed': 'done'}[status], 'createdAt': timestamp(offset(f, 'createdAt')), 'updatedAt': timestamp(offset(f, 'updatedAt'))})
        parent = f.get('parentWorkItemId')
        if parent in item_lookup and item_lookup[parent]['fields'].get('spaceId') == f['spaceId']:
            dependencies.append({'ticketId': ids[r['id']], 'dependsOnTicketId': ids[parent]})
        seen = {r['id']}
        depth = 0
        while parent in item_lookup and parent not in seen:
            seen.add(parent); depth += 1
            parent = item_lookup[parent]['fields'].get('parentWorkItemId')
        depth_counts[str(depth)] = depth_counts.get(str(depth), 0) + 1
        shape.append({'ticketId': ids[r['id']], 'parentTicketId': ids.get(f.get('parentWorkItemId')), 'status': status, 'createdOffsetMs': offset(f, 'createdAt'), 'updatedOffsetMs': offset(f, 'updatedAt')})
    asks = []
    for r in requests:
        f = r['fields']; kind = f.get('kind') or 'ask'; state = f.get('state')
        if kind not in KINDS or state not in {'open', 'resolved'} or f.get('spaceId') not in ids:
            raise ValueError('unsupported ask kind, state or missing project')
        options = [{'key': f'option-{i}', 'label': title(o.get('label')), 'danger': bool(o.get('danger')), 'primary': bool(o.get('primary'))} for i, o in enumerate(f.get('options') or [], 1)]
        if state == 'resolved' and not options:
            options.append({'key': 'resolution', 'label': '', 'danger': False, 'primary': False})
        resolution = {'key': options[0]['key'], 'label': options[0]['label'], 'by': 'person'} if state == 'resolved' else None
        asks.append({'id': ids[r['id']], 'projectId': ids[f['spaceId']], 'ticketId': ids.get(f.get('workItemId')), 'runId': None, 'nodeId': None, 'kind': kind, 'title': title(f.get('text')), 'detail': '', 'options': options, 'resolution': resolution})
    fixture = {'version': 1, 'projects': projects, 'tickets': tickets, 'ticketShape': shape, 'dependencies': dependencies, 'depthCounts': depth_counts, 'asks': asks, 'askCreatedOffsetsMs': [offset(r['fields'], 'createdAt') for r in requests]}
    encoded = json.dumps(fixture, indent=2, ensure_ascii=True) + '\n'
    # Generated content is allowlisted above; this additional denylist is a publication gate.
    denylist = {'cofactr', getpass.getuser(), socket.gethostname(), socket.gethostname().split('.')[0]}
    if any(len(word) >= 3 and word.casefold() in encoded.casefold() for word in denylist):
        raise ValueError('fixture failed the private-string denylist')
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(encoded, encoding='utf-8')
    print(f'projects={len(projects)} tickets={len(tickets)} asks={len(asks)}')


if __name__ == '__main__':
    try:
        main()
    except (ValueError, OSError, KeyError, TypeError, json.JSONDecodeError):
        raise SystemExit('fixture generation failed; inspect the backup and input paths locally')
