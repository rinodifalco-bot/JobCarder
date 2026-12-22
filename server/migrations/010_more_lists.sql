-- More admin-editable dropdown lists, so the remaining form fields have choices too.
INSERT INTO pick_lists (list, value, sort)
SELECT l.list, t.v, t.n * 10 FROM (VALUES
  ('job_task', ARRAY['Install network point', 'Install access point', 'Install CCTV camera', 'Clean and check CCTV cameras', 'Fibre installation', 'Wireless link installation', 'Fault finding: no internet', 'Fault finding: slow or dropping connection', 'Router setup', 'Software and firmware updates', 'Site survey for a quote']),
  ('fault', ARRAY['No power', 'Does not start up', 'Keeps restarting', 'No network connection', 'Slow', 'Overheating', 'Not charging', 'No picture', 'Not recording', 'Broken screen', 'Forgotten password', 'Lightning or surge damage', 'Water damage']),
  ('finding', ARRAY['Power supply faulty', 'Hard drive failed', 'Memory faulty', 'Battery worn out', 'Firmware corrupt', 'Wrong settings', 'Port damaged', 'Main board faulty', 'Cable or connector faulty', 'Virus or malware', 'Surge damage', 'No fault found']),
  ('fix', ARRAY['Replaced power supply', 'Replaced hard drive', 'Replaced memory', 'Replaced battery', 'Reloaded firmware', 'Reset and set up again', 'Replaced port or connector', 'Reinstalled Windows', 'Removed virus or malware', 'Replaced the unit', 'Not worth repairing', 'Tested, working']),
  ('done_note', ARRAY['Technician phoned in, job complete', 'Paper job card received', 'Done remotely', 'Customer confirmed it is working']),
  ('charge', ARRAY['Call-out fee', 'Travel', 'After-hours call-out', 'Courier', 'Outside repair', 'Equipment hire']),
  ('return_reason', ARRAY['Price missing or wrong', 'Hours look wrong', 'Wrong customer or account', 'Order number needed', 'Under warranty, should not be billed']),
  ('part_category', ARRAY['Cable', 'Connectors', 'Faceplates', 'Trunking and conduit', 'Network equipment', 'CCTV', 'Power', 'Fixings']),
  ('part_unit', ARRAY['each', 'm', 'box', 'roll', 'pack', 'pair', 'set']),
  ('job_title', ARRAY['Capturer', 'Accounts', 'Office manager', 'Workshop technician', 'Cabling technician', 'Senior technician']),
  ('contact_role', ARRAY['Owner', 'Manager', 'Accounts', 'IT', 'Reception', 'Security', 'Maintenance'])
) AS l(list, vals), unnest(l.vals) WITH ORDINALITY AS t(v, n)
ON CONFLICT DO NOTHING;
