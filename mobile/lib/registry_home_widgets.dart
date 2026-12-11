import 'package:flutter/material.dart';
import 'control_api.dart';
import 'ui.dart';

// Keep the existing server filter contract. Connection is not business access.
const registryFilters = <String, String>{
  'ALL': 'Tất cả',
  'ONLINE': 'Trực tuyến',
  'OFFLINE': 'Ngoại tuyến',
  'UNPAIRED': 'Chưa ghép nối',
  'PAUSED': 'Tạm dừng',
};

class RegistrySearchFilter extends StatelessWidget {
  const RegistrySearchFilter({super.key, required this.controller,
    required this.filter, required this.busy, required this.onSearch,
    required this.onFilter});
  final TextEditingController controller;
  final String filter;
  final bool busy;
  final VoidCallback onSearch;
  final ValueChanged<String> onFilter;

  @override
  Widget build(BuildContext context) => LayoutBuilder(builder: (context, box) {
    final search = TextField(
      key: const ValueKey('registry-search-field'), controller: controller,
      enabled: !busy, textInputAction: TextInputAction.search,
      onSubmitted: (_) => onSearch(),
      decoration: InputDecoration(
        labelText: 'Tìm kiếm NPP', hintText: 'Tên, ID, mã hoặc phiên bản',
        contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 16),
        suffixIcon: IconButton(tooltip: 'Tìm kiếm', onPressed: busy ? null : onSearch,
          icon: const Icon(Icons.search_rounded)),
      ),
    );
    final selected = registryFilters[filter] ?? registryFilters['ALL']!;
    final dropdown = Tooltip(message: 'Trạng thái: $selected', child: InputDecorator(
      key: const ValueKey('registry-filter-field'),
      decoration: InputDecoration(labelText: 'Trạng thái', enabled: !busy,
        contentPadding: const EdgeInsets.symmetric(horizontal: 10, vertical: 16)),
      child: DropdownButtonHideUnderline(child: DropdownButton<String>(
        key: const ValueKey('registry-status-filter'),
        value: filter, isExpanded: true, isDense: true, itemHeight: null,
        icon: const Icon(Icons.expand_more_rounded, size: 18),
        borderRadius: BorderRadius.circular(16),
        style: Theme.of(context).textTheme.bodyMedium?.copyWith(color: ink),
        selectedItemBuilder: (_) => [for (final label in registryFilters.values)
          Align(alignment: Alignment.centerLeft, child: Text(label,
            maxLines: 1, overflow: TextOverflow.ellipsis))],
        items: [for (final entry in registryFilters.entries)
          DropdownMenuItem(value: entry.key, child: ConstrainedBox(
            constraints: const BoxConstraints(minHeight: 48),
            child: Padding(padding: const EdgeInsets.symmetric(vertical: 8),
              child: Align(alignment: Alignment.centerLeft, child: Text(entry.value))),
          ))],
        onChanged: busy ? null : (value) {
          if (value != null && value != filter) onFilter(value);
        },
      )),
    ));
    // Preserve 70/30 on ordinary phones. Stack only for genuinely narrow
    // layouts or enlarged accessibility text; never shrink the user's font.
    if (box.maxWidth < 280 || MediaQuery.textScalerOf(context).scale(14) > 19) {
      return Column(crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [search, const SizedBox(height: 12), dropdown]);
    }
    return Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Expanded(flex: 7, child: search), const SizedBox(width: 10),
      Expanded(flex: 3, child: dropdown),
    ]);
  });
}

String registryHeartbeat(Object? raw) {
  final date = raw is String ? DateTime.tryParse(raw)?.toLocal() : null;
  if (date == null) return 'Chưa nhận heartbeat';
  String two(int value) => value.toString().padLeft(2, '0');
  return 'Heartbeat ${two(date.day)}/${two(date.month)} ${two(date.hour)}:${two(date.minute)}';
}

class RegistryInstanceCard extends StatelessWidget {
  const RegistryInstanceCard({super.key, required this.instance, this.onTap});
  final Json instance;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final inventory = jsonMap(instance['inventory']);
    final owner = instance['owner'] == null ? null : jsonMap(instance['owner']);
    final connection = instance['connection'];
    final online = connection == 'ONLINE';
    final unpaired = connection == 'UNPAIRED';
    final color = online ? const Color(0xff246447) : unpaired ? purple : const Color(0xff616575);
    final status = registryFilters[connection] ?? 'Chưa xác nhận';
    final access = !online ? 'Trạng thái thực tế chưa xác nhận'
        : instance['actualPaused'] == true ? 'Đang tạm dừng'
        : instance['actualPaused'] == false ? 'Đang mở' : 'Chưa xác nhận quyền truy cập';
    final ownerLabel = owner?['email'] is String && (owner!['email'] as String).isNotEmpty
        ? '${online ? 'Owner' : 'Owner gần nhất'}: ${owner['email']}' : 'Owner: Chưa xác nhận';
    final textTheme = Theme.of(context).textTheme;
    return Card(margin: const EdgeInsets.only(bottom: 12), clipBehavior: Clip.antiAlias,
      child: InkWell(onTap: onTap, child: Padding(padding: const EdgeInsets.all(16),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Container(width: 42, height: 42,
              decoration: BoxDecoration(color: const Color(0xfff1eafb), borderRadius: BorderRadius.circular(14)),
              child: const Icon(Icons.storefront_outlined, color: purple)),
            const SizedBox(width: 12),
            Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(display(inventory['displayName']), maxLines: 2, overflow: TextOverflow.ellipsis,
                style: textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700, color: ink)),
              const SizedBox(height: 3),
              Text(display(instance['id']), maxLines: 1, overflow: TextOverflow.ellipsis,
                style: textTheme.bodySmall?.copyWith(color: const Color(0xff676173))),
            ])),
            const SizedBox(width: 4), const Icon(Icons.chevron_right_rounded, color: purple),
          ]),
          const SizedBox(height: 12),
          Wrap(spacing: 10, runSpacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
            Container(padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
              decoration: BoxDecoration(color: color.withValues(alpha: .09), borderRadius: BorderRadius.circular(20)),
              child: Text(status, style: textTheme.labelMedium?.copyWith(color: color, fontWeight: FontWeight.w600))),
            Text(access, style: textTheme.bodySmall?.copyWith(color: const Color(0xff676173))),
          ]),
          const SizedBox(height: 12),
          Text(ownerLabel, maxLines: 2, overflow: TextOverflow.ellipsis, style: textTheme.bodySmall),
          const SizedBox(height: 5),
          Text(registryHeartbeat(instance['heartbeat']), style: textTheme.bodySmall?.copyWith(color: const Color(0xff676173))),
        ]),
      )),
    );
  }
}

class RegistryEmptyState extends StatelessWidget {
  const RegistryEmptyState({super.key, required this.filtered, required this.onReset});
  final bool filtered;
  final VoidCallback onReset;
  @override
  Widget build(BuildContext context) => Padding(padding: const EdgeInsets.symmetric(vertical: 32, horizontal: 16),
    child: Column(children: [
      Icon(filtered ? Icons.search_off_rounded : Icons.storefront_outlined, size: 40, color: purple),
      const SizedBox(height: 12),
      Text(filtered ? 'Không tìm thấy NPP' : 'Chưa có nhà phân phối', textAlign: TextAlign.center,
        style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700)),
      const SizedBox(height: 8),
      Text(filtered ? 'Thử tên, mã khác hoặc đổi trạng thái lọc.'
          : 'Thêm hồ sơ NPP đầu tiên để bắt đầu. Ghép nối chỉ thực hiện khi hạ tầng đã sẵn sàng.',
        textAlign: TextAlign.center, style: Theme.of(context).textTheme.bodyMedium),
      if (filtered) TextButton(onPressed: onReset, child: const Text('Xóa tìm kiếm và bộ lọc')),
    ]),
  );
}
